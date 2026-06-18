import { authFetch } from "@/lib/authFetch";
import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useLocation } from "wouter";
import { useAuth } from "@/contexts/AuthContext";
import { SearchableCombobox } from "@/components/ui/searchable-combobox";
import { buildSupplierOptions } from "@/lib/finance-utils";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

const API = import.meta.env.VITE_API_URL || "";

function useFetch<T>(url: string, deps: any[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { accessToken } = useAuth();
  const load = useCallback(async () => {
    if (!url) { setLoading(false); return; }
    setLoading(true);
    setError(null);
    const ctrl = new AbortController();
    try {
      const r = await authFetch(`${API}${url}`, { headers: { Authorization: `Bearer ${accessToken}` }, signal: ctrl.signal });
      if (r.ok) setData(await r.json());
      else setError(`Request failed (${r.status})`);
    } catch (e: any) {
      if (e.name !== "AbortError") setError(e.message || "Network error");
    }
    setLoading(false);
    return () => ctrl.abort();
  }, [url, accessToken, ...deps]);
  useEffect(() => { const cleanup = load(); return () => { cleanup?.then?.(fn => fn?.()); }; }, [load]);
  return { data, loading, error, reload: load };
}

function formatINR(n: number) {
  if (!n && n !== 0) return "Rs. 0";
  return `Rs. ${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
}

function formatDate(d: string) {
  if (!d) return "-";
  return new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

function formatDateTime(d: string) {
  if (!d) return "";
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return "";
  return dt.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

// Format an ISO instant in an explicit IANA timezone (e.g. the cadence the
// admin picked for the override digest), including a short tz label.
function formatDateTimeInZone(iso: string, tz: string) {
  if (!iso) return "";
  const dt = new Date(iso);
  if (isNaN(dt.getTime())) return "";
  try {
    return dt.toLocaleString("en-IN", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: tz,
      timeZoneName: "short",
    });
  } catch {
    return formatDateTime(iso);
  }
}

function escapeHtml(v: any): string {
  if (v === null || v === undefined) return "";
  return String(v)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function csvEscape(v: any): string {
  if (v === null || v === undefined) return "";
  let s = String(v);
  // Mitigate CSV formula injection in Excel/Sheets: prefix risky leading chars.
  if (s.length > 0 && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function downloadCsv(filename: string, headers: string[], rows: any[][]) {
  const lines = [headers.map(csvEscape).join(",")];
  for (const r of rows) lines.push(r.map(csvEscape).join(","));
  const blob = new Blob(["\ufeff" + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type Tab = "dashboard" | "ledger" | "coa" | "journals" | "reports" | "suppliers" | "purchase-inv" | "override-history" | "digest-history" | "ack-history" | "override-digest" | "vendor-pay" | "payroll" | "gst" | "tds" | "assets" | "budget" | "bank-recon" | "corporate" | "ai" | "match-tolerances";

export default function Finance() {
  const [tab, setTab] = useState<Tab>("dashboard");

  const tabs: { id: Tab; label: string }[] = [
    { id: "dashboard", label: "Dashboard" },
    { id: "coa", label: "Chart of Accounts" },
    { id: "journals", label: "Journal Entries" },
    { id: "reports", label: "Reports" },
    { id: "suppliers", label: "Suppliers" },
    { id: "purchase-inv", label: "Purchase Invoices" },
    { id: "override-history", label: "Override History" },
    { id: "digest-history", label: "Digest History" },
    { id: "ack-history", label: "Acknowledged History" },
    { id: "override-digest", label: "Override Digest" },
    { id: "vendor-pay", label: "Vendor Payments" },
    { id: "payroll", label: "Payroll" },
    { id: "gst", label: "GST" },
    { id: "tds", label: "TDS" },
    { id: "assets", label: "Fixed Assets" },
    { id: "budget", label: "Budget" },
    { id: "bank-recon", label: "Bank Recon" },
    { id: "corporate", label: "Corporate" },
    { id: "ai", label: "AI Insights" },
    { id: "match-tolerances", label: "Match Tolerances" },
  ];

  return (
    <div className="p-4 space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">Finance Module</h1>
      <div className="flex flex-wrap gap-1 border-b pb-2">
        {tabs.map(t => (
          <button key={t.id} onClick={() => setTab(t.id)}
            className={`px-3 py-1.5 text-sm rounded-t transition-colors ${tab === t.id ? "bg-primary text-white" : "text-gray-600 hover:bg-gray-100"}`}>
            {t.label}
          </button>
        ))}
      </div>
      {tab === "dashboard" && <DashboardTab />}
      {tab === "coa" && <ChartOfAccountsTab />}
      {tab === "journals" && <JournalEntriesTab />}
      {tab === "reports" && <ReportsTab />}
      {tab === "suppliers" && <SuppliersTab />}
      {tab === "purchase-inv" && <PurchaseInvoicesTab />}
      {tab === "override-history" && <OverrideHistoryTab />}
      {tab === "digest-history" && <DigestHistoryTab />}
      {tab === "ack-history" && <AckHistoryTab />}
      {tab === "override-digest" && <OverrideDigestSettingsTab />}
      {tab === "vendor-pay" && <VendorPaymentsTab />}
      {tab === "payroll" && <PayrollTab />}
      {tab === "gst" && <GstTab />}
      {tab === "tds" && <TdsTab />}
      {tab === "assets" && <AssetsTab />}
      {tab === "budget" && <BudgetTab />}
      {tab === "bank-recon" && <BankReconTab />}
      {tab === "corporate" && <CorporateTab />}
      {tab === "ai" && <AiInsightsTab />}
      {tab === "match-tolerances" && <MatchTolerancesTab />}
    </div>
  );
}

function KPICard({ title, value, sub }: { title: string; value: string; sub?: string }) {
  return (
    <div className="bg-white border rounded-lg p-4 shadow-sm">
      <p className="text-xs text-gray-500 uppercase tracking-wide">{title}</p>
      <p className="text-xl font-bold mt-1">{value}</p>
      {sub && <p className="text-xs text-gray-400 mt-0.5">{sub}</p>}
    </div>
  );
}

function formatCancellationCategory(c: string) {
  if (!c) return "Uncategorised";
  const spaced = String(c).replace(/_/g, " ").trim();
  if (!spaced) return "Uncategorised";
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

const CANCELLATION_RANGES = [
  { days: 7, label: "Last 7 days" },
  { days: 30, label: "Last 30 days" },
  { days: 90, label: "Last 90 days" },
];

function CancellationSummaryCard() {
  const [days, setDays] = useState(30);
  const [, navigate] = useLocation();
  const { data, loading, error } = useFetch<{ days: number; total: number; categories: { category: string; count: number }[] }>(
    `/api/billing/engine/cancellation-summary?days=${days}`,
    [days],
  );

  const categories = data?.categories || [];
  const total = data?.total || 0;
  const maxCount = categories.reduce((m, c) => Math.max(m, c.count), 0);

  return (
    <div className="bg-white border rounded-lg p-4">
      <div className="flex items-center justify-between mb-3">
        <h3 className="font-semibold text-sm">Cancellations by Category</h3>
        <select
          value={days}
          onChange={(e) => setDays(Number(e.target.value))}
          className="border rounded px-2 py-1 text-xs"
          data-testid="select-cancellation-range"
        >
          {CANCELLATION_RANGES.map((r) => (
            <option key={r.days} value={r.days}>{r.label}</option>
          ))}
        </select>
      </div>
      {loading && !data ? (
        <p className="text-sm text-gray-400">Loading...</p>
      ) : error ? (
        <p className="text-sm text-red-500">Couldn't load cancellation data ({error})</p>
      ) : categories.length === 0 ? (
        <p className="text-sm text-gray-400">No cancelled bills in this period</p>
      ) : (
        <div className="space-y-2">
          {categories.map((c) => {
            const pct = total > 0 ? Math.round((c.count / total) * 100) : 0;
            const barWidth = maxCount > 0 ? Math.round((c.count / maxCount) * 100) : 0;
            return (
              <a
                key={c.category}
                href={`/billing?status=cancelled&category=${encodeURIComponent(c.category)}`}
                onClick={(e) => {
                  e.preventDefault();
                  navigate(`/billing?status=cancelled&category=${encodeURIComponent(c.category)}`);
                }}
                className="block group cursor-pointer"
                data-testid={`cancellation-cat-${c.category}`}
              >
                <div className="flex justify-between items-baseline text-sm">
                  <span className="text-gray-700 group-hover:text-primary group-hover:underline">
                    {formatCancellationCategory(c.category)}
                  </span>
                  <span className="font-medium tabular-nums">{c.count} <span className="text-xs text-gray-400">({pct}%)</span></span>
                </div>
                <div className="mt-1 h-1.5 bg-gray-100 rounded-full overflow-hidden">
                  <div className="h-full bg-primary/70 group-hover:bg-primary rounded-full" style={{ width: `${barWidth}%` }} />
                </div>
              </a>
            );
          })}
          <div className="border-t pt-2 flex justify-between text-sm font-bold">
            <span>Total</span>
            <span className="tabular-nums">{total}</span>
          </div>
        </div>
      )}
    </div>
  );
}

function DashboardTab() {
  const { data: dash } = useFetch<any>("/api/finance/dashboard");
  const { data: arData } = useFetch<any>("/api/finance/reports/ar-ageing");
  const { data: apData } = useFetch<any[]>("/api/finance/reports/ap-ageing");

  if (!dash) return <p className="text-sm text-gray-400">Loading...</p>;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <KPICard title="Today Revenue" value={formatINR(dash.today_revenue)}
          sub={dash.revenue_change_pct ? `${dash.revenue_change_pct > 0 ? "+" : ""}${dash.revenue_change_pct}% vs yesterday` : "No change"} />
        <KPICard title="Collections" value={formatINR(dash.today_collection)}
          sub={`${dash.collection_rate}% of revenue`} />
        <KPICard title="Outstanding" value={formatINR(dash.total_outstanding)} />
        <KPICard title="Cash Position" value={formatINR(dash.cash_position)} sub="All bank accounts" />
        <KPICard title="TPA Pending" value={formatINR(dash.tpa_pending)} />
        <KPICard title="Corporate Due" value={formatINR(dash.corporate_due)} />
        <KPICard title="Bills Today" value={String(dash.bills_today)} />
      </div>

      <div className="grid md:grid-cols-2 gap-6">
        <div className="bg-white border rounded-lg p-4">
          <h3 className="font-semibold text-sm mb-3">AR Ageing Summary</h3>
          {arData?.summary ? (
            <div className="space-y-2">
              {Object.entries(arData.summary).map(([bucket, amt]) => (
                <div key={bucket} className="flex justify-between text-sm">
                  <span className="text-gray-600">{bucket} days</span>
                  <span className="font-medium">{formatINR(amt as number)}</span>
                </div>
              ))}
              <div className="border-t pt-2 flex justify-between text-sm font-bold">
                <span>Total</span>
                <span>{formatINR(arData.total)}</span>
              </div>
            </div>
          ) : <p className="text-sm text-gray-400">No outstanding receivables</p>}
        </div>

        <div className="bg-white border rounded-lg p-4">
          <h3 className="font-semibold text-sm mb-3">AP Outstanding</h3>
          {apData && apData.length > 0 ? (
            <div className="space-y-2 max-h-48 overflow-y-auto">
              {apData.slice(0, 10).map((r: any) => (
                <div key={r.id} className="flex justify-between text-sm">
                  <span className="text-gray-600 truncate max-w-[60%]">{r.supplier_name}</span>
                  <span className="font-medium">{formatINR(r.amount_outstanding)}</span>
                </div>
              ))}
            </div>
          ) : <p className="text-sm text-gray-400">No outstanding payables</p>}
        </div>

        <CancellationSummaryCard />
      </div>
    </div>
  );
}

function ChartOfAccountsTab() {
  const { data: accounts, loading, reload } = useFetch<any[]>("/api/finance/accounts?tree=true");
  const [showForm, setShowForm] = useState(false);
  const { accessToken } = useAuth();
  const [form, setForm] = useState({ account_code: "", account_name: "", account_type: "expense", account_subtype: "", level: 3, is_posting_account: true, parent_account_id: "" });

  const handleSave = async () => {
    const resp = await authFetch(`${API}/api/finance/accounts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ ...form, parent_account_id: form.parent_account_id ? parseInt(form.parent_account_id) : null }),
    });
    if (resp.ok) {
      setShowForm(false);
      setForm({ account_code: "", account_name: "", account_type: "expense", account_subtype: "", level: 3, is_posting_account: true, parent_account_id: "" });
      reload();
    } else { try { const e = await resp.json(); alert(e.error || "Failed to save"); } catch { alert("Failed to save account"); } }
  };

  function renderTree(nodes: any[], depth = 0): React.ReactElement[] {
    return nodes.flatMap((n: any) => [
      <tr key={n.id} className={`text-sm ${n.is_posting_account ? "" : "font-semibold bg-gray-50"}`}>
        <td className="px-3 py-1.5 border-b" style={{ paddingLeft: `${depth * 20 + 12}px` }}>{n.account_code}</td>
        <td className="px-3 py-1.5 border-b">{n.account_name}</td>
        <td className="px-3 py-1.5 border-b capitalize">{n.account_type}</td>
        <td className="px-3 py-1.5 border-b">{n.account_subtype || "-"}</td>
        <td className="px-3 py-1.5 border-b text-right">{formatINR(n.current_balance)}</td>
        <td className="px-3 py-1.5 border-b text-center">{n.is_posting_account ? "Yes" : "-"}</td>
      </tr>,
      ...(n.children?.length ? renderTree(n.children, depth + 1) : []),
    ]);
  }

  if (loading) return <p className="text-sm text-gray-400">Loading...</p>;

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h2 className="font-semibold">Chart of Accounts</h2>
        <button onClick={() => setShowForm(!showForm)} className="px-3 py-1.5 text-sm bg-primary text-white rounded">
          {showForm ? "Cancel" : "+ Add Account"}
        </button>
      </div>

      {showForm && (
        <div className="bg-white border rounded-lg p-4 grid grid-cols-3 gap-3">
          <input placeholder="Account Code" value={form.account_code} onChange={e => setForm({ ...form, account_code: e.target.value })} className="border rounded px-3 py-1.5 text-sm" />
          <input placeholder="Account Name" value={form.account_name} onChange={e => setForm({ ...form, account_name: e.target.value })} className="border rounded px-3 py-1.5 text-sm" />
          <select value={form.account_type} onChange={e => setForm({ ...form, account_type: e.target.value })} className="border rounded px-3 py-1.5 text-sm">
            <option value="asset">Asset</option><option value="liability">Liability</option><option value="income">Income</option><option value="expense">Expense</option><option value="equity">Equity</option>
          </select>
          <input placeholder="Subtype" value={form.account_subtype} onChange={e => setForm({ ...form, account_subtype: e.target.value })} className="border rounded px-3 py-1.5 text-sm" />
          <select value={form.level} onChange={e => setForm({ ...form, level: parseInt(e.target.value) })} className="border rounded px-3 py-1.5 text-sm">
            <option value={1}>Level 1 - Group</option><option value={2}>Level 2 - Sub-group</option><option value={3}>Level 3 - Ledger</option>
          </select>
          <button onClick={handleSave} className="bg-primary text-white rounded px-3 py-1.5 text-sm">Save</button>
        </div>
      )}

      <div className="bg-white border rounded-lg overflow-auto max-h-[70vh]">
        <table className="w-full text-left">
          <thead className="bg-gray-50 sticky top-0">
            <tr className="text-xs text-gray-500 uppercase">
              <th className="px-3 py-2 border-b">Code</th>
              <th className="px-3 py-2 border-b">Name</th>
              <th className="px-3 py-2 border-b">Type</th>
              <th className="px-3 py-2 border-b">Subtype</th>
              <th className="px-3 py-2 border-b text-right">Balance</th>
              <th className="px-3 py-2 border-b text-center">Posting</th>
            </tr>
          </thead>
          <tbody>{accounts ? renderTree(accounts) : null}</tbody>
        </table>
      </div>
    </div>
  );
}

function JournalEntriesTab() {
  const { data: journals, loading, reload } = useFetch<any[]>("/api/finance/journals");
  const [showForm, setShowForm] = useState(false);
  const [viewId, setViewId] = useState<number | null>(null);
  const { data: detail } = useFetch<any>(viewId ? `/api/finance/journals/${viewId}` : "", [viewId]);
  const { data: accounts } = useFetch<any[]>("/api/finance/accounts");
  const { accessToken } = useAuth();

  const [form, setForm] = useState({ entry_date: new Date().toISOString().slice(0, 10), narration: "", entry_type: "manual", lines: [{ account_id: "", debit_amount: "", credit_amount: "", cost_centre: "" }, { account_id: "", debit_amount: "", credit_amount: "", cost_centre: "" }] });

  const postingAccounts = accounts?.filter((a: any) => a.is_posting_account) || [];
  const totalDr = form.lines.reduce((s, l) => s + parseFloat(l.debit_amount || "0"), 0);
  const totalCr = form.lines.reduce((s, l) => s + parseFloat(l.credit_amount || "0"), 0);

  const handleSave = async () => {
    const lines = form.lines.filter(l => l.account_id && (parseFloat(l.debit_amount || "0") > 0 || parseFloat(l.credit_amount || "0") > 0))
      .map(l => ({ account_id: parseInt(l.account_id), debit_amount: parseFloat(l.debit_amount || "0"), credit_amount: parseFloat(l.credit_amount || "0"), cost_centre: l.cost_centre || null }));
    const resp = await authFetch(`${API}/api/finance/journals`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ ...form, lines }),
    });
    if (resp.ok) { setShowForm(false); reload(); }
    else { try { const err = await resp.json(); alert(err.error || "Failed to save"); } catch { alert("Failed to save journal entry"); } }
  };

  const postJournal = async (id: number) => {
    await authFetch(`${API}/api/finance/journals/${id}/post`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    reload();
    if (viewId === id) setViewId(null);
  };

  const addLine = () => setForm({ ...form, lines: [...form.lines, { account_id: "", debit_amount: "", credit_amount: "", cost_centre: "" }] });
  const updateLine = (idx: number, field: string, val: string) => {
    const lines = [...form.lines];
    (lines[idx] as any)[field] = val;
    setForm({ ...form, lines });
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h2 className="font-semibold">Journal Entries</h2>
        <button onClick={() => { setShowForm(!showForm); setViewId(null); }} className="px-3 py-1.5 text-sm bg-primary text-white rounded">
          {showForm ? "Cancel" : "+ New Entry"}
        </button>
      </div>

      {showForm && (
        <div className="bg-white border rounded-lg p-4 space-y-3">
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="text-xs text-gray-500">Date</label>
              <input type="date" value={form.entry_date} onChange={e => setForm({ ...form, entry_date: e.target.value })} className="w-full border rounded px-3 py-1.5 text-sm" />
            </div>
            <div>
              <label className="text-xs text-gray-500">Type</label>
              <select value={form.entry_type} onChange={e => setForm({ ...form, entry_type: e.target.value })} className="w-full border rounded px-3 py-1.5 text-sm">
                <option value="manual">Manual</option><option value="billing">Billing</option><option value="payment">Payment</option><option value="purchase">Purchase</option><option value="payroll">Payroll</option><option value="depreciation">Depreciation</option><option value="adjustment">Adjustment</option>
              </select>
            </div>
            <div>
              <label className="text-xs text-gray-500">Narration</label>
              <input value={form.narration} onChange={e => setForm({ ...form, narration: e.target.value })} className="w-full border rounded px-3 py-1.5 text-sm" placeholder="Description of entry" />
            </div>
          </div>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-xs text-gray-500 border-b">
                <th className="py-1 text-left">Account</th>
                <th className="py-1 text-right w-32">Debit</th>
                <th className="py-1 text-right w-32">Credit</th>
                <th className="py-1 text-left w-28">Cost Centre</th>
              </tr>
            </thead>
            <tbody>
              {form.lines.map((l, i) => (
                <tr key={i}>
                  <td className="py-1"><SearchableCombobox
                    options={postingAccounts.map((a: any) => ({ value: String(a.id), label: `${a.account_code} - ${a.account_name}` }))}
                    value={l.account_id ? String(l.account_id) : ""}
                    onChange={(v) => updateLine(i, "account_id", v)}
                    placeholder="Select account…"
                    searchPlaceholder="Search accounts…"
                    emptyText="No accounts match."
                    ariaLabel="Account"
                    className="w-full"
                    triggerClassName="w-full min-w-0"
                  /></td>
                  <td className="py-1"><input type="number" value={l.debit_amount} onChange={e => updateLine(i, "debit_amount", e.target.value)} className="w-full border rounded px-2 py-1 text-sm text-right" placeholder="0" /></td>
                  <td className="py-1"><input type="number" value={l.credit_amount} onChange={e => updateLine(i, "credit_amount", e.target.value)} className="w-full border rounded px-2 py-1 text-sm text-right" placeholder="0" /></td>
                  <td className="py-1"><input value={l.cost_centre} onChange={e => updateLine(i, "cost_centre", e.target.value)} className="w-full border rounded px-2 py-1 text-sm" placeholder="OPD/IPD..." /></td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t font-semibold text-sm">
                <td className="py-1">Totals</td>
                <td className="py-1 text-right">{formatINR(totalDr)}</td>
                <td className="py-1 text-right">{formatINR(totalCr)}</td>
                <td className="py-1">
                  {Math.abs(totalDr - totalCr) > 0.01 && <span className="text-red-600 text-xs">Diff: {formatINR(totalDr - totalCr)}</span>}
                </td>
              </tr>
            </tfoot>
          </table>
          <div className="flex gap-2">
            <button onClick={addLine} className="text-sm text-primary underline">+ Add Line</button>
            <button onClick={handleSave} disabled={Math.abs(totalDr - totalCr) > 0.01 || !form.narration} className="ml-auto px-4 py-1.5 text-sm bg-primary text-white rounded disabled:opacity-40">Save Draft</button>
          </div>
        </div>
      )}

      {viewId && detail && (
        <div className="bg-white border rounded-lg p-4 space-y-3">
          <div className="flex justify-between">
            <div>
              <p className="font-semibold">{detail.entry_number}</p>
              <p className="text-sm text-gray-500">{formatDate(detail.entry_date)} | {detail.entry_type} | Status: <span className={detail.status === 'posted' ? 'text-green-700' : 'text-amber-600'}>{detail.status}</span></p>
            </div>
            <button onClick={() => setViewId(null)} className="text-sm text-gray-400 hover:text-gray-600">Close</button>
          </div>
          <p className="text-sm">{detail.narration}</p>
          <table className="w-full text-sm">
            <thead><tr className="text-xs text-gray-500 border-b"><th className="py-1 text-left">Account</th><th className="py-1 text-right">Debit</th><th className="py-1 text-right">Credit</th></tr></thead>
            <tbody>
              {detail.lines?.map((l: any) => (
                <tr key={l.id} className="border-b">
                  <td className="py-1">{l.account_code} - {l.account_name}</td>
                  <td className="py-1 text-right">{parseFloat(l.debit_amount) > 0 ? formatINR(l.debit_amount) : ""}</td>
                  <td className="py-1 text-right">{parseFloat(l.credit_amount) > 0 ? formatINR(l.credit_amount) : ""}</td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr className="font-semibold"><td className="py-1">Total</td><td className="py-1 text-right">{formatINR(detail.total_debit)}</td><td className="py-1 text-right">{formatINR(detail.total_credit)}</td></tr></tfoot>
          </table>
          {detail.status === "draft" && <button onClick={() => postJournal(detail.id)} className="px-3 py-1.5 text-sm bg-green-600 text-white rounded">Post Entry</button>}
        </div>
      )}

      <div className="bg-white border rounded-lg overflow-auto">
        <table className="w-full text-sm text-left">
          <thead className="bg-gray-50">
            <tr className="text-xs text-gray-500 uppercase">
              <th className="px-3 py-2">Entry No.</th><th className="px-3 py-2">Date</th><th className="px-3 py-2">Type</th><th className="px-3 py-2">Narration</th><th className="px-3 py-2 text-right">Debit</th><th className="px-3 py-2 text-right">Credit</th><th className="px-3 py-2">Status</th>
            </tr>
          </thead>
          <tbody>
            {journals?.map((j: any) => (
              <tr key={j.id} className="border-b hover:bg-gray-50 cursor-pointer" onClick={() => { setViewId(j.id); setShowForm(false); }}>
                <td className="px-3 py-2 font-mono text-xs">{j.entry_number}</td>
                <td className="px-3 py-2">{formatDate(j.entry_date)}</td>
                <td className="px-3 py-2 capitalize">{j.entry_type}</td>
                <td className="px-3 py-2 truncate max-w-xs">{j.narration}</td>
                <td className="px-3 py-2 text-right">{formatINR(j.total_debit)}</td>
                <td className="px-3 py-2 text-right">{formatINR(j.total_credit)}</td>
                <td className="px-3 py-2"><span className={`px-2 py-0.5 text-xs rounded ${j.status === 'posted' ? 'bg-green-100 text-green-700' : j.status === 'reversed' ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-700'}`}>{j.status}</span></td>
              </tr>
            ))}
            {(!journals || journals.length === 0) && <tr><td colSpan={7} className="px-3 py-6 text-center text-gray-400">No journal entries yet</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ReportsTab() {
  const [report, setReport] = useState<"pl" | "bs" | "tb" | "cf" | "ar" | "dr" | "dept">("pl");
  const [dateRange, setDateRange] = useState({ from: "2025-04-01", to: new Date().toISOString().slice(0, 10) });
  const { data: plData } = useFetch<any>(report === "pl" ? `/api/finance/reports/pl?from_date=${dateRange.from}&to_date=${dateRange.to}` : "", [report, dateRange]);
  const { data: bsData } = useFetch<any>(report === "bs" ? `/api/finance/reports/balance-sheet?as_at=${dateRange.to}` : "", [report, dateRange]);
  const { data: tbData } = useFetch<any>(report === "tb" ? `/api/finance/reports/trial-balance?from_date=${dateRange.from}&to_date=${dateRange.to}` : "", [report, dateRange]);
  const { data: cfData } = useFetch<any>(report === "cf" ? `/api/finance/reports/cash-flow?from_date=${dateRange.from}&to_date=${dateRange.to}` : "", [report, dateRange]);
  const { data: arData } = useFetch<any>(report === "ar" ? `/api/finance/reports/ar-ageing` : "", [report]);
  const { data: drData } = useFetch<any[]>(report === "dr" ? `/api/finance/reports/doctor-revenue?from_date=${dateRange.from}&to_date=${dateRange.to}` : "", [report, dateRange]);
  const { data: deptData } = useFetch<any[]>(report === "dept" ? `/api/finance/reports/dept-revenue?from_date=${dateRange.from}&to_date=${dateRange.to}` : "", [report, dateRange]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2 items-center">
        {(["pl", "bs", "tb", "cf", "ar", "dr", "dept"] as const).map(r => (
          <button key={r} onClick={() => setReport(r)}
            className={`px-3 py-1 text-sm rounded ${report === r ? "bg-primary text-white" : "bg-gray-100"}`}>
            {{ pl: "P&L", bs: "Balance Sheet", tb: "Trial Balance", cf: "Cash Flow", ar: "AR Ageing", dr: "Doctor Revenue", dept: "Dept Revenue" }[r]}
          </button>
        ))}
        <div className="ml-auto flex gap-2">
          <input type="date" value={dateRange.from} onChange={e => setDateRange({ ...dateRange, from: e.target.value })} className="border rounded px-2 py-1 text-sm" />
          <input type="date" value={dateRange.to} onChange={e => setDateRange({ ...dateRange, to: e.target.value })} className="border rounded px-2 py-1 text-sm" />
        </div>
      </div>

      <div className="bg-white border rounded-lg p-4">
        {report === "pl" && plData && (
          <div className="space-y-4">
            <h3 className="font-bold text-lg">Profit & Loss Statement</h3>
            <p className="text-sm text-gray-500">{formatDate(dateRange.from)} to {formatDate(dateRange.to)}</p>
            <div className="space-y-1">
              <p className="font-semibold text-sm text-green-700 border-b pb-1">REVENUE</p>
              {plData.income?.filter((r: any) => parseFloat(r.amount) !== 0).map((r: any) => (
                <div key={r.account_code} className="flex justify-between text-sm pl-4">
                  <span>{r.account_name}</span><span>{formatINR(r.amount)}</span>
                </div>
              ))}
              <div className="flex justify-between font-bold text-sm border-t pt-1"><span>Total Revenue</span><span>{formatINR(plData.total_income)}</span></div>
            </div>
            <div className="space-y-1">
              <p className="font-semibold text-sm text-red-700 border-b pb-1">EXPENSES</p>
              {plData.expenses?.filter((r: any) => parseFloat(r.amount) !== 0).map((r: any) => (
                <div key={r.account_code} className="flex justify-between text-sm pl-4">
                  <span>{r.account_name}</span><span>{formatINR(r.amount)}</span>
                </div>
              ))}
              <div className="flex justify-between font-bold text-sm border-t pt-1"><span>Total Expenses</span><span>{formatINR(plData.total_expense)}</span></div>
            </div>
            <div className="border-t-2 border-double pt-2 space-y-1">
              <div className="flex justify-between text-sm"><span>EBITDA</span><span className="font-bold">{formatINR(plData.ebitda)}</span></div>
              <div className="flex justify-between text-sm"><span>Depreciation</span><span>({formatINR(plData.depreciation)})</span></div>
              <div className="flex justify-between text-sm"><span>EBIT</span><span className="font-bold">{formatINR(plData.ebit)}</span></div>
              <div className="flex justify-between text-sm"><span>Interest</span><span>({formatINR(plData.interest)})</span></div>
              <div className="flex justify-between font-bold text-base border-t pt-1"><span>Net Profit / (Loss)</span><span className={plData.net_profit >= 0 ? "text-green-700" : "text-red-700"}>{formatINR(plData.net_profit)}</span></div>
            </div>
          </div>
        )}

        {report === "bs" && bsData && (
          <div className="space-y-4">
            <h3 className="font-bold text-lg">Balance Sheet</h3>
            <p className="text-sm text-gray-500">As at {formatDate(dateRange.to)}</p>
            <div className="grid md:grid-cols-2 gap-6">
              <div>
                <p className="font-semibold text-sm border-b pb-1">ASSETS</p>
                {bsData.assets?.map((r: any) => <div key={r.account_code} className="flex justify-between text-sm pl-2"><span>{r.account_name}</span><span>{formatINR(r.balance || r.current_balance)}</span></div>)}
                <div className="flex justify-between font-bold text-sm border-t mt-2 pt-1"><span>Total Assets</span><span>{formatINR(bsData.total_assets)}</span></div>
              </div>
              <div>
                <p className="font-semibold text-sm border-b pb-1">LIABILITIES</p>
                {bsData.liabilities?.map((r: any) => <div key={r.account_code} className="flex justify-between text-sm pl-2"><span>{r.account_name}</span><span>{formatINR(r.balance || r.current_balance)}</span></div>)}
                <div className="flex justify-between font-bold text-sm border-t mt-2 pt-1"><span>Total Liabilities</span><span>{formatINR(bsData.total_liabilities)}</span></div>
                <p className="font-semibold text-sm border-b pb-1 mt-4">EQUITY</p>
                {bsData.equity?.map((r: any) => <div key={r.account_code} className="flex justify-between text-sm pl-2"><span>{r.account_name}</span><span>{formatINR(r.balance || r.current_balance)}</span></div>)}
                <div className="flex justify-between font-bold text-sm border-t mt-2 pt-1"><span>Total L + E</span><span>{formatINR(bsData.total_liabilities_equity)}</span></div>
              </div>
            </div>
          </div>
        )}

        {report === "tb" && tbData && (
          <div>
            <h3 className="font-bold text-lg mb-2">Trial Balance</h3>
            <table className="w-full text-sm">
              <thead><tr className="text-xs text-gray-500 border-b"><th className="py-1 text-left">Code</th><th className="py-1 text-left">Account</th><th className="py-1 text-right">Debit</th><th className="py-1 text-right">Credit</th><th className="py-1 text-right">Net</th></tr></thead>
              <tbody>
                {tbData.accounts?.map((a: any) => (
                  <tr key={a.id} className="border-b"><td className="py-1">{a.account_code}</td><td className="py-1">{a.account_name}</td><td className="py-1 text-right">{formatINR(a.total_debit)}</td><td className="py-1 text-right">{formatINR(a.total_credit)}</td><td className="py-1 text-right font-medium">{formatINR(a.net_balance)}</td></tr>
                ))}
              </tbody>
              <tfoot><tr className="font-bold border-t-2"><td colSpan={2}>Totals</td><td className="text-right">{formatINR(tbData.totals?.total_debit)}</td><td className="text-right">{formatINR(tbData.totals?.total_credit)}</td><td></td></tr></tfoot>
            </table>
          </div>
        )}

        {report === "cf" && cfData && (
          <div className="space-y-3">
            <h3 className="font-bold text-lg">Cash Flow Statement</h3>
            <div className="flex justify-between text-sm"><span>Operating Activities</span><span className="font-medium">{formatINR(cfData.operating)}</span></div>
            <div className="flex justify-between text-sm"><span>Investing Activities</span><span className="font-medium">{formatINR(cfData.investing)}</span></div>
            <div className="flex justify-between text-sm"><span>Financing Activities</span><span className="font-medium">{formatINR(cfData.financing)}</span></div>
            <div className="flex justify-between font-bold border-t pt-2"><span>Net Change in Cash</span><span>{formatINR(cfData.net_change)}</span></div>
          </div>
        )}

        {report === "ar" && arData && (
          <div>
            <h3 className="font-bold text-lg mb-2">Accounts Receivable Ageing</h3>
            <div className="grid grid-cols-4 gap-4 mb-4">
              {Object.entries(arData.summary || {}).map(([b, v]) => <KPICard key={b} title={`${b} days`} value={formatINR(v as number)} />)}
            </div>
            <table className="w-full text-sm">
              <thead><tr className="text-xs text-gray-500 border-b"><th className="py-1 text-left">Bill No.</th><th className="py-1 text-left">Patient</th><th className="py-1 text-right">Total</th><th className="py-1 text-right">Outstanding</th><th className="py-1 text-right">Days</th><th className="py-1">Bucket</th></tr></thead>
              <tbody>
                {arData.details?.slice(0, 20).map((r: any) => (
                  <tr key={r.id} className="border-b"><td className="py-1">{r.bill_number}</td><td className="py-1">{r.patient_name}</td><td className="py-1 text-right">{formatINR(r.total_amount)}</td><td className="py-1 text-right font-medium">{formatINR(r.outstanding)}</td><td className="py-1 text-right">{r.days_outstanding}</td><td className="py-1"><span className={`px-2 py-0.5 text-xs rounded ${r.ageing_bucket === '90+' ? 'bg-red-100 text-red-700' : r.ageing_bucket === '61-90' ? 'bg-orange-100 text-orange-700' : r.ageing_bucket === '31-60' ? 'bg-yellow-100 text-yellow-700' : 'bg-green-100 text-green-700'}`}>{r.ageing_bucket}</span></td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {report === "dr" && drData && (
          <div>
            <h3 className="font-bold text-lg mb-2">Doctor Revenue Report</h3>
            <table className="w-full text-sm">
              <thead><tr className="text-xs text-gray-500 border-b"><th className="py-1 text-left">Doctor</th><th className="py-1 text-left">Department</th><th className="py-1 text-right">Bills</th><th className="py-1 text-right">Revenue</th><th className="py-1 text-right">Collected</th></tr></thead>
              <tbody>
                {drData.map((r: any) => <tr key={r.id} className="border-b"><td className="py-1">{r.doctor_name}</td><td className="py-1">{r.department}</td><td className="py-1 text-right">{r.bill_count}</td><td className="py-1 text-right">{formatINR(r.total_revenue)}</td><td className="py-1 text-right">{formatINR(r.collected)}</td></tr>)}
                {drData.length === 0 && <tr><td colSpan={5} className="py-4 text-center text-gray-400">No doctor revenue data</td></tr>}
              </tbody>
            </table>
          </div>
        )}

        {report === "dept" && deptData && (
          <div>
            <h3 className="font-bold text-lg mb-2">Department Revenue Report</h3>
            <table className="w-full text-sm">
              <thead><tr className="text-xs text-gray-500 border-b"><th className="py-1 text-left">Department</th><th className="py-1 text-right">Bills</th><th className="py-1 text-right">Revenue</th><th className="py-1 text-right">Collected</th></tr></thead>
              <tbody>
                {deptData.map((r: any) => <tr key={r.department} className="border-b"><td className="py-1">{r.department || "Unassigned"}</td><td className="py-1 text-right">{r.bill_count}</td><td className="py-1 text-right">{formatINR(r.total_revenue)}</td><td className="py-1 text-right">{formatINR(r.collected)}</td></tr>)}
                {deptData.length === 0 && <tr><td colSpan={4} className="py-4 text-center text-gray-400">No department revenue data</td></tr>}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function SuppliersTab() {
  const { data: suppliers, reload } = useFetch<any[]>("/api/finance/suppliers");
  const [showForm, setShowForm] = useState(false);
  const { accessToken } = useAuth();
  const [form, setForm] = useState({ supplier_name: "", supplier_type: "other", gstin: "", pan: "", contact_person: "", email: "", phone: "", address: "", payment_terms_days: "30", tds_applicable: false, tds_section: "", tds_rate: "0" });
  const [stmtSupplier, setStmtSupplier] = useState<any | null>(null);

  const today = new Date().toISOString().slice(0, 10);
  const ninetyAgo = new Date(Date.now() - 90 * 24 * 3600 * 1000).toISOString().slice(0, 10);
  const [showOverrideExport, setShowOverrideExport] = useState(false);
  const [overrideRange, setOverrideRange] = useState({ from_date: ninetyAgo, to_date: today });
  const [overrideExporting, setOverrideExporting] = useState(false);
  const [overrideExportError, setOverrideExportError] = useState<string | null>(null);

  // Column picker for the consolidated override CSV export. Keys must match the
  // backend COLUMN_DEFS registry in finance.ts (override-history CSV branch).
  const OVERRIDE_EXPORT_COLUMNS: { key: string; label: string }[] = [
    { key: "system_reference", label: "Invoice Reference" },
    { key: "invoice_number", label: "Invoice Number" },
    { key: "supplier_code", label: "Supplier Code" },
    { key: "supplier_name", label: "Supplier" },
    { key: "gstin", label: "GSTIN" },
    { key: "branch_name", label: "Branch" },
    { key: "invoice_date", label: "Invoice Date" },
    { key: "total_amount", label: "Invoice Total" },
    { key: "breach_value", label: "Breach Value" },
    { key: "match_status", label: "Match Status" },
    { key: "approver", label: "Approver" },
    { key: "override_at", label: "Overridden At" },
    { key: "override_reason", label: "Override Reason" },
    { key: "invoice_id", label: "Invoice ID" },
    { key: "supplier_id", label: "Supplier ID" },
    { key: "branch_id", label: "Branch ID" },
  ];
  const OVERRIDE_EXPORT_DEFAULT_COLS = [
    "system_reference",
    "invoice_number",
    "supplier_code",
    "supplier_name",
    "branch_name",
    "invoice_date",
    "total_amount",
    "breach_value",
    "match_status",
    "approver",
    "override_at",
    "override_reason",
  ];
  const OVERRIDE_EXPORT_COLS_KEY = "finance.overrideExport.columns";
  const [overrideCols, setOverrideCols] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(OVERRIDE_EXPORT_COLS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          const valid = parsed.filter((c: any) => typeof c === "string" && OVERRIDE_EXPORT_COLUMNS.some(col => col.key === c));
          if (valid.length > 0) return valid;
        }
      }
    } catch {}
    return OVERRIDE_EXPORT_DEFAULT_COLS;
  });

  const persistOverrideCols = (cols: string[]) => {
    setOverrideCols(cols);
    try { localStorage.setItem(OVERRIDE_EXPORT_COLS_KEY, JSON.stringify(cols)); } catch {}
  };
  const toggleOverrideCol = (key: string) => {
    // Preserve canonical registry order so the CSV is predictable regardless of click order.
    const set = new Set(overrideCols);
    if (set.has(key)) set.delete(key); else set.add(key);
    persistOverrideCols(OVERRIDE_EXPORT_COLUMNS.filter(c => set.has(c.key)).map(c => c.key));
  };

  const handleSave = async () => {
    const resp = await authFetch(`${API}/api/finance/suppliers`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ ...form, payment_terms_days: parseInt(form.payment_terms_days), tds_rate: parseFloat(form.tds_rate) }),
    });
    if (resp.ok) { setShowForm(false); reload(); }
    else { try { const e = await resp.json(); alert(e.error || "Failed to save"); } catch { alert("Failed to save supplier"); } }
  };

  const downloadAllOverrides = async (format: "csv" | "xlsx" = "csv") => {
    setOverrideExportError(null);
    if (overrideRange.from_date && overrideRange.to_date && overrideRange.from_date > overrideRange.to_date) {
      setOverrideExportError("'From' date must be on or before 'To' date.");
      return;
    }
    setOverrideExporting(true);
    try {
      const qs = new URLSearchParams();
      if (overrideRange.from_date) qs.set("from_date", overrideRange.from_date);
      if (overrideRange.to_date) qs.set("to_date", overrideRange.to_date);
      qs.set("format", format);
      qs.set("columns", overrideCols.join(","));
      const resp = await authFetch(`${API}/api/finance/reports/override-history?${qs.toString()}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!resp.ok) {
        let msg = `Export failed (${resp.status})`;
        try { const j = await resp.json(); if (j?.error) msg = j.error; } catch {}
        throw new Error(msg);
      }
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const fromTag = overrideRange.from_date || "all";
      const toTag = overrideRange.to_date || "all";
      a.download = `all-supplier-overrides-${fromTag}-to-${toTag}.${format}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e: any) {
      setOverrideExportError(e?.message || "Export failed");
    } finally {
      setOverrideExporting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h2 className="font-semibold">Suppliers / Vendors</h2>
        <div className="flex gap-2">
          <button
            onClick={() => setShowOverrideExport(v => !v)}
            className="px-3 py-1.5 text-sm border border-amber-300 bg-amber-50 text-amber-800 rounded hover:bg-amber-100">
            {showOverrideExport ? "Hide override export" : "Download all overrides"}
          </button>
          <button onClick={() => setShowForm(!showForm)} className="px-3 py-1.5 text-sm bg-primary text-white rounded">{showForm ? "Cancel" : "+ Add Supplier"}</button>
        </div>
      </div>

      {showOverrideExport && (
        <div className="bg-amber-50 border border-amber-200 rounded-lg p-4 space-y-3">
          <p className="text-sm text-amber-900 font-medium">Consolidated override export</p>
          <p className="text-xs text-amber-800">Downloads one file (CSV or Excel) with every three-way-match override across all suppliers in the selected date range. Pick which columns to include below — your selection is remembered for next time.</p>
          <div className="flex flex-wrap gap-2 items-end">
            <div>
              <label className="block text-xs text-amber-900">From</label>
              <input type="date" value={overrideRange.from_date} onChange={e => setOverrideRange({ ...overrideRange, from_date: e.target.value })} className="border rounded px-2 py-1 text-sm" />
            </div>
            <div>
              <label className="block text-xs text-amber-900">To</label>
              <input type="date" value={overrideRange.to_date} onChange={e => setOverrideRange({ ...overrideRange, to_date: e.target.value })} className="border rounded px-2 py-1 text-sm" />
            </div>
            <button
              onClick={() => downloadAllOverrides("csv")}
              disabled={overrideExporting || overrideCols.length === 0}
              className="px-3 py-1.5 text-sm bg-amber-700 text-white rounded disabled:opacity-50">
              {overrideExporting ? "Exporting…" : "Download CSV"}
            </button>
            <button
              onClick={() => downloadAllOverrides("xlsx")}
              disabled={overrideExporting || overrideCols.length === 0}
              className="px-3 py-1.5 text-sm bg-amber-700 text-white rounded disabled:opacity-50">
              {overrideExporting ? "Exporting…" : "Download Excel"}
            </button>
          </div>
          <div className="border-t border-amber-200 pt-2">
            <div className="flex items-center justify-between mb-1">
              <p className="text-xs font-medium text-amber-900">Columns ({overrideCols.length} selected)</p>
              <div className="flex gap-3 text-xs">
                <button type="button" onClick={() => persistOverrideCols(OVERRIDE_EXPORT_COLUMNS.map(c => c.key))} className="text-amber-700 hover:underline">Select all</button>
                <button type="button" onClick={() => persistOverrideCols([...OVERRIDE_EXPORT_DEFAULT_COLS])} className="text-amber-700 hover:underline">Reset to default</button>
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-1">
              {OVERRIDE_EXPORT_COLUMNS.map(col => (
                <label key={col.key} className="flex items-center gap-2 text-xs text-amber-900 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={overrideCols.includes(col.key)}
                    onChange={() => toggleOverrideCol(col.key)}
                  />
                  {col.label}
                </label>
              ))}
            </div>
            {overrideCols.length === 0 && <p className="text-xs text-red-600 mt-1">Select at least one column to export.</p>}
          </div>
          {overrideExportError && <p className="text-sm text-red-600">{overrideExportError}</p>}
        </div>
      )}
      {showForm && (
        <div className="bg-white border rounded-lg p-4 grid grid-cols-3 gap-3">
          <input placeholder="Supplier Name *" value={form.supplier_name} onChange={e => setForm({ ...form, supplier_name: e.target.value })} className="border rounded px-3 py-1.5 text-sm" />
          <select value={form.supplier_type} onChange={e => setForm({ ...form, supplier_type: e.target.value })} className="border rounded px-3 py-1.5 text-sm">
            <option value="medicine">Medicine</option><option value="consumable">Consumable</option><option value="equipment">Equipment</option><option value="service">Service</option><option value="laundry">Laundry</option><option value="housekeeping">Housekeeping</option><option value="food">Food</option><option value="it">IT</option><option value="maintenance">Maintenance</option><option value="other">Other</option>
          </select>
          <input placeholder="GSTIN" value={form.gstin} onChange={e => setForm({ ...form, gstin: e.target.value })} className="border rounded px-3 py-1.5 text-sm" />
          <input placeholder="PAN" value={form.pan} onChange={e => setForm({ ...form, pan: e.target.value })} className="border rounded px-3 py-1.5 text-sm" />
          <input placeholder="Contact Person" value={form.contact_person} onChange={e => setForm({ ...form, contact_person: e.target.value })} className="border rounded px-3 py-1.5 text-sm" />
          <input placeholder="Phone" value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} className="border rounded px-3 py-1.5 text-sm" />
          <input placeholder="Email" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} className="border rounded px-3 py-1.5 text-sm" />
          <input placeholder="Payment Terms (days)" type="number" value={form.payment_terms_days} onChange={e => setForm({ ...form, payment_terms_days: e.target.value })} className="border rounded px-3 py-1.5 text-sm" />
          <div className="flex items-center gap-2"><input type="checkbox" checked={form.tds_applicable} onChange={e => setForm({ ...form, tds_applicable: e.target.checked })} /><span className="text-sm">TDS Applicable</span></div>
          <button onClick={handleSave} className="bg-primary text-white rounded px-3 py-1.5 text-sm col-span-3">Save Supplier</button>
        </div>
      )}
      <div className="bg-white border rounded-lg overflow-auto">
        <table className="w-full text-sm text-left">
          <thead className="bg-gray-50"><tr className="text-xs text-gray-500 uppercase"><th className="px-3 py-2">Code</th><th className="px-3 py-2">Name</th><th className="px-3 py-2">Type</th><th className="px-3 py-2">Contact</th><th className="px-3 py-2">Phone</th><th className="px-3 py-2 text-right">Outstanding</th><th className="px-3 py-2">TDS</th><th className="px-3 py-2"></th></tr></thead>
          <tbody>
            {suppliers?.map((s: any) => (
              <tr key={s.id} className="border-b hover:bg-gray-50">
                <td className="px-3 py-2 font-mono text-xs">{s.supplier_code}</td><td className="px-3 py-2">{s.supplier_name}</td><td className="px-3 py-2 capitalize">{s.supplier_type}</td><td className="px-3 py-2">{s.contact_person}</td><td className="px-3 py-2">{s.phone}</td><td className="px-3 py-2 text-right">{formatINR(s.current_outstanding)}</td><td className="px-3 py-2">{s.tds_applicable ? s.tds_section || "Yes" : "-"}</td>
                <td className="px-3 py-2"><button onClick={() => setStmtSupplier(s)} className="text-xs text-primary underline">Statement</button></td>
              </tr>
            ))}
            {(!suppliers || suppliers.length === 0) && <tr><td colSpan={8} className="px-3 py-6 text-center text-gray-400">No suppliers added yet</td></tr>}
          </tbody>
        </table>
      </div>

      {stmtSupplier && (
        <SupplierStatement supplier={stmtSupplier} onClose={() => setStmtSupplier(null)} />
      )}
    </div>
  );
}

function SupplierStatement({ supplier, onClose }: { supplier: any; onClose: () => void }) {
  const { data: ledger, loading, error } = useFetch<any[]>(`/api/finance/suppliers/${supplier.id}/ledger`, [supplier.id]);
  const overrideCount = (ledger || []).filter((r: any) => r.type === "invoice" && r.match_overridden).length;

  const exportCsv = () => {
    const list = ledger || [];
    const headers = [
      "Date", "Type", "Reference", "Debit", "Credit", "Balance", "Status",
      "Match Status", "Match Overridden", "Override Reason", "Override By", "Override At",
    ];
    const rows = list.map((r: any) => [
      r.date ? new Date(r.date).toISOString().slice(0, 10) : "",
      r.type || "",
      r.reference || "",
      r.debit ?? "",
      r.credit ?? "",
      r.balance ?? "",
      r.status || "",
      r.match_status || "",
      r.match_overridden ? "yes" : "no",
      r.match_overridden ? (r.override_reason || "") : "",
      r.match_overridden ? (r.override_by_name || "") : "",
      r.match_overridden && r.override_at ? new Date(r.override_at).toISOString() : "",
    ]);
    const safeName = (supplier.supplier_code || supplier.supplier_name || "supplier").toString().replace(/[^a-zA-Z0-9_-]+/g, "_");
    const stamp = new Date().toISOString().slice(0, 10);
    downloadCsv(`supplier-statement-${safeName}-${stamp}.csv`, headers, rows);
  };

  const exportPdf = () => {
    const list = ledger || [];
    const rowsHtml = list.map((r: any) => {
      const overrideHtml = r.match_overridden
        ? `<div style="color:#92400e;margin-top:2px"><strong>Override:</strong> ${escapeHtml(r.override_by_name || "unknown")}${r.override_at ? " on " + escapeHtml(formatDateTime(r.override_at)) : ""}${r.override_reason ? `<br/><em>"${escapeHtml(r.override_reason)}"</em>` : ""}</div>`
        : "";
      return `<tr>
        <td>${escapeHtml(formatDate(r.date))}</td>
        <td style="text-transform:capitalize">${escapeHtml(r.type || "")}</td>
        <td style="font-family:monospace;font-size:11px">${escapeHtml(r.reference || "")}</td>
        <td style="text-align:right">${r.debit ? escapeHtml(formatINR(Number(r.debit))) : "-"}</td>
        <td style="text-align:right">${r.credit ? escapeHtml(formatINR(Number(r.credit))) : "-"}</td>
        <td style="text-align:right">${escapeHtml(formatINR(Number(r.balance || 0)))}</td>
        <td>${escapeHtml(r.match_status || "")}${overrideHtml}</td>
      </tr>`;
    }).join("");
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Supplier Statement — ${escapeHtml(supplier.supplier_name)}</title>
      <style>
        body { font-family: Arial, sans-serif; padding: 24px; color: #111; }
        h1 { font-size: 18px; margin: 0 0 4px; }
        .meta { color: #555; font-size: 12px; margin-bottom: 12px; }
        .alert { background:#fef3c7; border:1px solid #fcd34d; padding:8px 10px; border-radius:4px; font-size:12px; color:#92400e; margin-bottom:12px; }
        table { width: 100%; border-collapse: collapse; font-size: 12px; }
        th, td { border-bottom: 1px solid #e5e7eb; padding: 6px 8px; vertical-align: top; text-align: left; }
        th { background: #f3f4f6; text-transform: uppercase; font-size: 10px; color: #6b7280; }
        @media print { .no-print { display: none; } }
      </style></head><body>
      <h1>Supplier Statement — ${escapeHtml(supplier.supplier_name)}</h1>
      <div class="meta">${escapeHtml(supplier.supplier_code || "")} · ${escapeHtml(supplier.supplier_type || "")} · Generated ${escapeHtml(formatDateTime(new Date().toISOString()))}</div>
      ${overrideCount > 0 ? `<div class="alert">${overrideCount} invoice${overrideCount === 1 ? "" : "s"} approved with a three-way-match override.</div>` : ""}
      <table>
        <thead><tr><th>Date</th><th>Type</th><th>Reference</th><th style="text-align:right">Debit</th><th style="text-align:right">Credit</th><th style="text-align:right">Balance</th><th>Match / Override</th></tr></thead>
        <tbody>${rowsHtml || `<tr><td colspan="7" style="text-align:center;color:#9ca3af;padding:24px">No transactions</td></tr>`}</tbody>
      </table>
      <p class="no-print" style="margin-top:16px;font-size:11px;color:#6b7280">Use your browser's Print dialog to save this statement as a PDF.</p>
      <script>window.onload = function() { setTimeout(function() { window.print(); }, 150); };</script>
      </body></html>`;
    const w = window.open("", "_blank");
    if (!w) return;
    w.document.open();
    w.document.write(html);
    w.document.close();
  };

  return (
    <div className="bg-white border rounded-lg p-4 space-y-3">
      <div className="flex justify-between items-start">
        <div>
          <p className="font-semibold text-sm">Supplier Statement — {supplier.supplier_name}</p>
          <p className="text-xs text-gray-500">{supplier.supplier_code} · {supplier.supplier_type}</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={exportCsv}
            disabled={!ledger || ledger.length === 0}
            className="text-xs px-3 py-1 border rounded bg-white hover:bg-gray-50 disabled:opacity-40">
            Download CSV
          </button>
          <button
            onClick={exportPdf}
            disabled={!ledger || ledger.length === 0}
            className="text-xs px-3 py-1 border rounded bg-white hover:bg-gray-50 disabled:opacity-40">
            Download PDF
          </button>
          <button onClick={onClose} className="text-xs text-gray-500 hover:text-gray-700">Close</button>
        </div>
      </div>

      {overrideCount > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded px-3 py-2 text-xs text-amber-800">
          {overrideCount} invoice{overrideCount === 1 ? "" : "s"} approved with a three-way-match override.
        </div>
      )}

      {loading && <p className="text-sm text-gray-400">Loading statement...</p>}
      {error && <p className="text-sm text-red-600">{error}</p>}

      <div className="overflow-auto">
        <table className="w-full text-sm text-left">
          <thead className="bg-gray-50">
            <tr className="text-xs text-gray-500 uppercase">
              <th className="px-3 py-2">Date</th>
              <th className="px-3 py-2">Type</th>
              <th className="px-3 py-2">Reference</th>
              <th className="px-3 py-2 text-right">Debit</th>
              <th className="px-3 py-2 text-right">Credit</th>
              <th className="px-3 py-2 text-right">Balance</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Match / Override</th>
            </tr>
          </thead>
          <tbody>
            {ledger?.map((r: any, idx: number) => (
              <tr key={idx} className="border-b align-top">
                <td className="px-3 py-2">{formatDate(r.date)}</td>
                <td className="px-3 py-2 capitalize">{r.type}</td>
                <td className="px-3 py-2 font-mono text-xs">{r.reference}</td>
                <td className="px-3 py-2 text-right">{r.debit ? formatINR(Number(r.debit)) : "-"}</td>
                <td className="px-3 py-2 text-right">{r.credit ? formatINR(Number(r.credit)) : "-"}</td>
                <td className="px-3 py-2 text-right">{formatINR(Number(r.balance))}</td>
                <td className="px-3 py-2 capitalize text-xs">{r.status}</td>
                <td className="px-3 py-2 text-xs">
                  {r.type === "invoice" && r.match_status ? (
                    <div>
                      <span className={`px-2 py-0.5 rounded ${r.match_status === "passed" ? "bg-green-100 text-green-700" : r.match_status === "overridden" ? "bg-amber-100 text-amber-700" : r.match_status === "not_applicable" ? "bg-gray-100 text-gray-600" : "bg-red-100 text-red-700"}`}>
                        {r.match_status}
                      </span>
                      {r.match_overridden && (
                        <div className="mt-1 text-amber-800">
                          Override by <span className="font-medium">{r.override_by_name || "unknown"}</span>
                          {r.override_at && <span className="text-gray-500"> on {formatDate(r.override_at)}</span>}
                          {r.override_reason && <div className="italic text-gray-700">“{r.override_reason}”</div>}
                        </div>
                      )}
                    </div>
                  ) : <span className="text-gray-300">—</span>}
                </td>
              </tr>
            ))}
            {(!ledger || ledger.length === 0) && !loading && (
              <tr><td colSpan={8} className="px-3 py-6 text-center text-gray-400">No transactions yet</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function PurchaseInvoicesTab() {
  const { accessToken } = useAuth();
  const matchFilterOptions = ["all", "passed", "overridden", "failed", "not_applicable"] as const;
  type MatchFilter = typeof matchFilterOptions[number];
  const [matchFilter, setMatchFilter] = useState<MatchFilter>("all");
  const [overrideOnly, setOverrideOnly] = useState(false);
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");

  const listQuery = (() => {
    const params = new URLSearchParams();
    if (matchFilter !== "all") params.set("match_status", matchFilter);
    if (overrideOnly) params.set("match_overridden", "true");
    if (fromDate) params.set("from_date", fromDate);
    if (toDate) params.set("to_date", toDate);
    const qs = params.toString();
    return `/api/finance/purchase-invoices${qs ? `?${qs}` : ""}`;
  })();

  const { data: invoices, reload } = useFetch<any[]>(listQuery, [listQuery]);
  // Capture report reload so we can refresh the override roll-up after approvals.
  const reportQuery = (() => {
    const p = new URLSearchParams();
    if (fromDate) p.set("from_date", fromDate);
    if (toDate) p.set("to_date", toDate);
    const qs = p.toString();
    return `/api/finance/reports/match-overrides${qs ? `?${qs}` : ""}`;
  })();
  const { data: overrideReport, reload: reloadReport } = useFetch<any>(reportQuery, [reportQuery]);

  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [match, setMatch] = useState<any>(null);
  const [matchLoading, setMatchLoading] = useState(false);
  const [overrideReason, setOverrideReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  const selectedInv = invoices?.find((i: any) => i.id === selectedId);

  // Task #779: surface approved supplier advances with remaining balance so the
  // accountant can apply them straight from the invoice review panel.
  const advancesQuery = selectedInv?.supplier_id
    ? `/api/finance/vendor-payments?supplier_id=${selectedInv.supplier_id}&is_advance=true&status=approved`
    : "";
  const { data: supplierAdvances, reload: reloadAdvances } =
    useFetch<any[]>(advancesQuery, [advancesQuery]);
  // Only trust the fetched list if it actually belongs to the currently
  // selected supplier — useFetch keeps the previous response in `data` while
  // the new request is in flight, which would otherwise briefly show another
  // supplier's advances after switching invoices.
  const advancesMatchSelection =
    !!selectedInv?.supplier_id &&
    (supplierAdvances || []).every(
      (a: any) => Number(a.supplier_id) === Number(selectedInv.supplier_id),
    );
  const availableAdvances = advancesMatchSelection
    ? (supplierAdvances || []).filter(
        (a: any) => Number(a.advance_outstanding || 0) > 0.01,
      )
    : [];
  const [advanceBusyId, setAdvanceBusyId] = useState<number | null>(null);
  const [advanceMsg, setAdvanceMsg] = useState<string | null>(null);
  // Task #856: optional inline amount editor. The banner row can be expanded to
  // reveal an editable field so an accountant can apply *less* than the default
  // min(advance_outstanding, invoice_outstanding) — e.g. to hold part of the
  // advance back. `expandedAdvanceId` tracks which row is open; `advanceAmounts`
  // holds the in-progress text per advance id (kept as a string so the field can
  // be cleared/typed freely before we coerce to a number on Apply).
  const [expandedAdvanceId, setExpandedAdvanceId] = useState<number | null>(null);
  const [advanceAmounts, setAdvanceAmounts] = useState<Record<number, string>>({});

  // Task #771: inline drill-through for the linked posted journal entry. Lets
  // finance staff inspect the Dr Inventory / Dr ITC / Cr AP breakdown straight
  // from the purchase invoice row instead of hunting for the id in the
  // Journals tab. Works for clean and override approvals alike — both set
  // journal_entry_id on the invoice.
  const [jeViewId, setJeViewId] = useState<number | null>(null);
  const [jeDetail, setJeDetail] = useState<any>(null);
  const [jeLoading, setJeLoading] = useState(false);
  const [jeError, setJeError] = useState<string | null>(null);

  // Guards against out-of-order responses: clicking JE A then JE B quickly
  // could let a slow A response clobber B's detail. We only apply a response
  // if its id still matches the most recent request.
  const jeRequestId = useRef(0);

  const openJournal = async (id: number) => {
    const reqId = ++jeRequestId.current;
    setJeViewId(id);
    setJeDetail(null);
    setJeError(null);
    setJeLoading(true);
    try {
      const r = await authFetch(`${API}/api/finance/journals/${id}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (jeRequestId.current !== reqId) return;
      if (r.ok) setJeDetail(await r.json());
      else if (r.status === 404) setJeError("Journal entry not found.");
      else if (r.status === 403) setJeError("This journal entry is outside your branch scope.");
      else setJeError(`Failed to load journal entry (${r.status})`);
    } catch (e: any) {
      if (jeRequestId.current !== reqId) return;
      setJeError(e?.message || "network error");
    } finally {
      if (jeRequestId.current === reqId) setJeLoading(false);
    }
  };

  const closeJournal = () => {
    setJeViewId(null);
    setJeDetail(null);
    setJeError(null);
    setJeLoading(false);
  };

  const applyAdvance = async (advance: any, amountOverride?: number) => {
    if (!selectedInv) return;
    const remainingAdvance = Number(advance.advance_outstanding || 0);
    const invoiceOutstanding = Number(selectedInv.amount_outstanding || 0);
    const cap = Math.min(remainingAdvance, invoiceOutstanding);
    // When an override is supplied (inline editor), clamp it to the same cap the
    // server enforces and reject non-positive / NaN input. Otherwise apply the
    // full default amount.
    let amount = cap;
    if (amountOverride !== undefined) {
      if (!Number.isFinite(amountOverride) || amountOverride <= 0.01) {
        setAdvanceMsg("Enter an amount greater than zero to apply.");
        return;
      }
      if (amountOverride > cap + 0.001) {
        setAdvanceMsg(`Amount cannot exceed ${formatINR(cap)} (advance / invoice cap).`);
        return;
      }
      amount = Math.min(amountOverride, cap);
    }
    if (amount <= 0.01) {
      setAdvanceMsg("Nothing to settle: invoice has no outstanding balance.");
      return;
    }
    setAdvanceBusyId(advance.id);
    setAdvanceMsg(null);
    try {
      const r = await authFetch(`${API}/api/finance/vendor-payments/${advance.id}/settle`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ allocations: [{ invoice_id: selectedInv.id, amount }] }),
      });
      if (!r.ok) {
        let msg = `Failed to apply advance (${r.status})`;
        try { const j = await r.json(); msg = `${j.error || msg}${j.details ? ": " + j.details.join("; ") : ""}`; } catch {}
        setAdvanceMsg(msg);
        return;
      }
      setAdvanceMsg(`Applied ${formatINR(amount)} from ${advance.payment_number} to this invoice.`);
      // Collapse the inline editor and clear its draft so a re-expanded row
      // re-defaults to the (now updated) cap rather than the stale typed value.
      setExpandedAdvanceId(null);
      setAdvanceAmounts((prev) => {
        const next = { ...prev };
        delete next[advance.id];
        return next;
      });
      // Refresh both the invoice list (outstanding balance) and the advance list
      // (remaining balance) so the banner updates in place.
      reload();
      reloadAdvances();
      reloadReport();
    } catch (e: any) {
      setAdvanceMsg(`Failed to apply advance: ${e?.message || "network error"}`);
    } finally {
      // Always clear the busy flag so the apply buttons stay clickable even if
      // the request threw (network drop, abort, etc.).
      setAdvanceBusyId(null);
    }
  };

  const loadMatch = async (id: number) => {
    setMatchLoading(true);
    setError(null);
    setMatch(null);
    setOverrideReason("");
    setSelectedId(id);
    setAdvanceMsg(null);
    const r = await authFetch(`${API}/api/finance/purchase-invoices/${id}/match`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (r.ok) setMatch(await r.json());
    else setError(`Match check failed (${r.status})`);
    setMatchLoading(false);
  };

  const approve = async (override: boolean) => {
    if (!selectedId) return;
    setError(null);
    const r = await authFetch(`${API}/api/finance/purchase-invoices/${selectedId}/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify(override ? { override: true, override_reason: overrideReason } : {}),
    });
    const body = await r.json().catch(() => ({}));
    if (r.ok) {
      setSelectedId(null);
      setMatch(null);
      reload();
      reloadReport();
    } else if (r.status === 422 && body?.match) {
      setMatch(body.match);
      setError(body.message || body.error || "Three-way match failed");
    } else if (r.status === 403) {
      setError(body?.error || "You are not permitted to override this match.");
    } else {
      setError(body?.error || `Approval failed (${r.status})`);
    }
  };

  const matchPassed = !!match?.passed;
  const matchApplicable = match ? match.applicable !== false : true;
  const overrideRequired = match && matchApplicable && !matchPassed;
  const canOverride = !!match?.can_override;

  return (
    <div className="space-y-4">
      <h2 className="font-semibold">Purchase Invoices</h2>

      <div className="bg-white border rounded-lg p-3 flex flex-wrap items-end gap-3 text-sm">
        <label className="flex flex-col gap-0.5">
          <span className="text-xs text-gray-500">Match status</span>
          <select
            value={matchFilter}
            onChange={e => {
              const v = e.target.value;
              if ((matchFilterOptions as readonly string[]).includes(v)) setMatchFilter(v as MatchFilter);
            }}
            className="border rounded px-2 py-1 text-sm">

            <option value="all">All</option>
            <option value="passed">Passed</option>
            <option value="overridden">Overridden</option>
            <option value="failed">Failed</option>
            <option value="not_applicable">Not applicable</option>
          </select>
        </label>
        <label className="flex items-center gap-2 pb-1">
          <input type="checkbox" checked={overrideOnly} onChange={e => setOverrideOnly(e.target.checked)} />
          <span>Overrides only</span>
        </label>
        <label className="flex flex-col gap-0.5">
          <span className="text-xs text-gray-500">From</span>
          <input type="date" value={fromDate} onChange={e => setFromDate(e.target.value)} className="border rounded px-2 py-1 text-sm" />
        </label>
        <label className="flex flex-col gap-0.5">
          <span className="text-xs text-gray-500">To</span>
          <input type="date" value={toDate} onChange={e => setToDate(e.target.value)} className="border rounded px-2 py-1 text-sm" />
        </label>
        {(matchFilter !== "all" || overrideOnly || fromDate || toDate) && (
          <button onClick={() => { setMatchFilter("all"); setOverrideOnly(false); setFromDate(""); setToDate(""); }}
            className="text-xs text-gray-500 underline pb-1">Reset filters</button>
        )}
        <button
          onClick={() => {
            const list = invoices || [];
            const headers = [
              "Reference", "Supplier", "Invoice Number", "Invoice Date",
              "Total Amount", "Outstanding", "Status",
              "Match Status", "Match Overridden", "Override Reason",
              "Override By", "Override At",
            ];
            const rows = list.map((i: any) => [
              i.system_reference || "",
              i.supplier_name || "",
              i.invoice_number || "",
              i.invoice_date ? new Date(i.invoice_date).toISOString().slice(0, 10) : "",
              i.total_amount ?? "",
              i.amount_outstanding ?? "",
              i.status || "",
              i.match_status || "",
              i.match_overridden ? "yes" : "no",
              i.match_overridden ? (i.override_reason || "") : "",
              i.match_overridden ? (i.override_by_name || i.override_by_username || (i.override_by ? `User #${i.override_by}` : "")) : "",
              i.match_overridden && i.override_at ? new Date(i.override_at).toISOString() : "",
            ]);
            const stamp = new Date().toISOString().slice(0, 10);
            downloadCsv(`purchase-invoices-${stamp}.csv`, headers, rows);
          }}
          disabled={!invoices || invoices.length === 0}
          className="ml-auto text-xs px-3 py-1.5 border rounded bg-white hover:bg-gray-50 disabled:opacity-40">
          Download CSV
        </button>
      </div>

      {overrideReport && (
        <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-sm">
          <p className="font-semibold text-amber-800">
            Match overrides {fromDate || toDate ? "in selected period" : "to date"}: {overrideReport.total_overrides || 0}
          </p>
          {overrideReport.by_user?.length > 0 ? (
            <div className="mt-2 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
              {overrideReport.by_user.map((u: any) => (
                <div key={u.user_id} className="bg-white rounded border border-amber-100 px-2 py-1 text-xs">
                  <span className="font-medium">{u.user_name}</span>: {u.override_count} override{u.override_count === 1 ? "" : "s"}
                  <span className="text-gray-500"> · {formatINR(u.total_amount)}</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-amber-700 mt-1">No overrides recorded.</p>
          )}
        </div>
      )}

      <div className="bg-white border rounded-lg overflow-auto">
        <table className="w-full text-sm text-left">
          <thead className="bg-gray-50"><tr className="text-xs text-gray-500 uppercase"><th className="px-3 py-2">Ref</th><th className="px-3 py-2">Supplier</th><th className="px-3 py-2">Inv No.</th><th className="px-3 py-2">Date</th><th className="px-3 py-2 text-right">Total</th><th className="px-3 py-2 text-right">Outstanding</th><th className="px-3 py-2">3-Way</th><th className="px-3 py-2">Override</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">JE</th><th className="px-3 py-2">Actions</th></tr></thead>
          <tbody>
            {invoices?.map((i: any) => (
              <tr key={i.id} className="border-b">
                <td className="px-3 py-2 font-mono text-xs">
                  {i.system_reference}
                  {(i.source_type === "auto_grn" || i.source_type === "manual_grn") && (
                    <span
                      title={i.source_type === "auto_grn" ? "Auto-drafted from approved GRN" : "Created from GRN"}
                      className="ml-1 inline-block text-[10px] px-1.5 py-0.5 rounded bg-blue-100 text-blue-700 align-middle"
                    >
                      From GRN
                    </span>
                  )}
                </td>
                <td className="px-3 py-2">{i.supplier_name}</td>
                <td className="px-3 py-2">{i.invoice_number}</td>
                <td className="px-3 py-2">{formatDate(i.invoice_date)}</td>
                <td className="px-3 py-2 text-right">{formatINR(i.total_amount)}</td>
                <td className="px-3 py-2 text-right">{formatINR(i.amount_outstanding)}</td>
                <td className="px-3 py-2">
                  {i.match_status ? (
                    <span className={`text-xs px-2 py-0.5 rounded ${i.match_status === "passed" ? "bg-green-100 text-green-700" : i.match_status === "overridden" ? "bg-amber-100 text-amber-700" : i.match_status === "not_applicable" ? "bg-gray-100 text-gray-600" : "bg-red-100 text-red-700"}`}>
                      {i.match_status}{i.match_overridden ? " (override)" : ""}
                    </span>
                  ) : i.three_way_match ? <span className="text-xs text-gray-500">pending</span> : <span className="text-xs text-gray-400">—</span>}
                </td>
                <td className="px-3 py-2 text-xs">
                  {i.match_overridden ? (
                    <div>
                      <div className="text-amber-800 font-medium">{i.override_by_name || i.override_by_username || `User #${i.override_by}`}</div>
                      {i.override_at && <div className="text-gray-500">{formatDate(i.override_at)}</div>}
                      {i.override_reason && <div className="text-gray-700 italic mt-0.5 max-w-xs">“{i.override_reason}”</div>}
                    </div>
                  ) : <span className="text-gray-300">—</span>}
                </td>
                <td className="px-3 py-2 capitalize">{i.status}</td>
                <td className="px-3 py-2 text-xs">
                  {i.journal_entry_id ? (
                    <button
                      onClick={() => openJournal(i.journal_entry_id)}
                      className="text-primary underline font-mono hover:text-primary/80"
                      title="View the posted journal entry (debit/credit breakdown)"
                      data-testid={`view-journal-${i.journal_entry_id}`}
                    >
                      #{i.journal_entry_id}
                    </button>
                  ) : (
                    <span className="text-gray-500">—</span>
                  )}
                </td>
                <td className="px-3 py-2">
                  {(i.status === "draft" || i.status === "pending_approval") && (
                    <button onClick={() => loadMatch(i.id)} className="text-xs text-primary underline">Review &amp; Approve</button>
                  )}
                </td>
              </tr>
            ))}
            {(!invoices || invoices.length === 0) && <tr><td colSpan={11} className="px-3 py-6 text-center text-gray-400">No purchase invoices</td></tr>}
          </tbody>
        </table>
      </div>

      {selectedId && (
        <div className="bg-white border rounded-lg p-4 space-y-3">
          <div className="flex justify-between items-start">
            <div>
              <p className="font-semibold text-sm">Three-Way Match Review {selectedInv ? `— ${selectedInv.system_reference}` : ""}</p>
              {selectedInv && <p className="text-xs text-gray-500">{selectedInv.supplier_name} · {formatDate(selectedInv.invoice_date)} · Total {formatINR(selectedInv.total_amount)}</p>}
            </div>
            <button onClick={() => { setSelectedId(null); setMatch(null); setError(null); setAdvanceMsg(null); }} className="text-xs text-gray-500 hover:text-gray-700">Close</button>
          </div>

          {availableAdvances.length > 0 && (
            <div
              className="bg-indigo-50 border border-indigo-200 rounded-lg p-3 text-sm space-y-2"
              data-testid="supplier-advances-banner"
            >
              <p className="font-semibold text-indigo-800">
                {selectedInv?.supplier_name || "This supplier"} has {availableAdvances.length} approved advance{availableAdvances.length === 1 ? "" : "s"} available — total {formatINR(availableAdvances.reduce((s: number, a: any) => s + Number(a.advance_outstanding || 0), 0))}.
              </p>
              <ul className="space-y-1.5">
                {availableAdvances.map((a: any) => {
                  const remaining = Number(a.advance_outstanding || 0);
                  const invoiceOut = Number(selectedInv?.amount_outstanding || 0);
                  const applyAmt = Math.min(remaining, invoiceOut);
                  const disabled = advanceBusyId !== null || invoiceOut <= 0.01;
                  const expanded = expandedAdvanceId === a.id;
                  // Draft value for the inline editor: falls back to the full
                  // default cap when the user hasn't typed anything yet.
                  const draft = advanceAmounts[a.id] ?? String(applyAmt);
                  const draftNum = Number(draft);
                  const draftInvalid =
                    draft.trim() === "" ||
                    !Number.isFinite(draftNum) ||
                    draftNum <= 0.01 ||
                    draftNum > applyAmt + 0.001;
                  return (
                    <li key={a.id} className="bg-white border border-indigo-100 rounded px-2 py-1.5 space-y-1.5">
                      <div className="flex items-center justify-between gap-3">
                        <div className="text-xs">
                          <span className="font-mono text-indigo-700">{a.payment_number}</span>
                          <span className="text-gray-500"> · paid {formatDate(a.payment_date)}</span>
                          <span className="text-gray-700"> · remaining {formatINR(remaining)}</span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            onClick={() => {
                              setExpandedAdvanceId(expanded ? null : a.id);
                              setAdvanceMsg(null);
                            }}
                            disabled={invoiceOut <= 0.01}
                            title={invoiceOut <= 0.01 ? "Invoice has no outstanding balance" : "Apply a custom amount"}
                            className="text-xs px-2 py-1 rounded border border-indigo-300 text-indigo-700 hover:bg-indigo-100 disabled:opacity-40"
                            data-testid={`toggle-advance-amount-${a.id}`}
                            aria-expanded={expanded}
                          >
                            {expanded ? "Cancel" : "Edit amount"}
                          </button>
                          <button
                            onClick={() => applyAdvance(a)}
                            disabled={disabled}
                            title={invoiceOut <= 0.01 ? "Invoice has no outstanding balance" : `Settle ${formatINR(applyAmt)} of this advance against the current invoice`}
                            className="text-xs px-2 py-1 rounded bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40"
                            data-testid={`apply-advance-${a.id}`}
                          >
                            {advanceBusyId === a.id && !expanded ? "Applying…" : `Apply ${formatINR(applyAmt)}`}
                          </button>
                        </div>
                      </div>
                      {expanded && (
                        <div className="flex items-center gap-2 pt-1 border-t border-indigo-50">
                          <label className="text-xs text-gray-600 whitespace-nowrap" htmlFor={`advance-amount-${a.id}`}>
                            Amount to apply
                          </label>
                          <input
                            id={`advance-amount-${a.id}`}
                            type="number"
                            min={0}
                            max={applyAmt}
                            step="0.01"
                            value={draft}
                            onChange={(e) =>
                              setAdvanceAmounts((prev) => ({ ...prev, [a.id]: e.target.value }))
                            }
                            className="w-28 text-xs border border-indigo-200 rounded px-2 py-1"
                            data-testid={`advance-amount-input-${a.id}`}
                          />
                          <span className="text-xs text-gray-400 whitespace-nowrap">max {formatINR(applyAmt)}</span>
                          <button
                            onClick={() => applyAdvance(a, draftNum)}
                            disabled={advanceBusyId !== null || draftInvalid}
                            className="text-xs px-2 py-1 rounded bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40 ml-auto"
                            data-testid={`apply-advance-custom-${a.id}`}
                          >
                            {advanceBusyId === a.id ? "Applying…" : "Apply this amount"}
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
              {advanceMsg && <p className="text-xs text-indigo-900">{advanceMsg}</p>}
            </div>
          )}
          {availableAdvances.length === 0 && advanceMsg && (
            <div className="bg-indigo-50 border border-indigo-200 rounded-lg p-2 text-xs text-indigo-900">
              {advanceMsg}
            </div>
          )}

          {matchLoading && <p className="text-sm text-gray-400">Running match...</p>}

          {match && (
            <div className="space-y-2">
              <div className={`px-3 py-2 rounded text-sm ${!matchApplicable ? "bg-gray-50 text-gray-700" : matchPassed ? "bg-green-50 text-green-800" : "bg-red-50 text-red-800"}`}>
                {!matchApplicable
                  ? "Three-way match not applicable to this invoice."
                  : matchPassed
                    ? "Match passed — within configured tolerances."
                    : "Match failed — review breaches below."}
                {match.errors?.length > 0 && <span className="block mt-1 text-xs">Errors: {match.errors.join(", ")}</span>}
              </div>

              {match.header && (
                <div className="text-xs">
                  <span className="font-semibold">Header:</span>{" "}
                  <span className={match.header.passed ? "text-green-700" : "text-red-700"}>
                    {match.header.message} (Invoice {formatINR(match.header.actual)} vs PO {formatINR(match.header.expected)})
                  </span>
                </div>
              )}

              {match.lines?.length > 0 && (
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-gray-500 border-b">
                      <th className="text-left py-1">Line</th>
                      <th className="text-left py-1">Item</th>
                      <th className="text-right py-1">Qty</th>
                      <th className="text-right py-1">Price</th>
                      <th className="text-left py-1">Checks</th>
                    </tr>
                  </thead>
                  <tbody>
                    {match.lines.map((l: any) => (
                      <tr key={l.line_number} className="border-b align-top">
                        <td className="py-1">{l.line_number}</td>
                        <td className="py-1">{l.item_id ?? "—"}</td>
                        <td className="py-1 text-right">{l.quantity}</td>
                        <td className="py-1 text-right">{l.unit_price}</td>
                        <td className="py-1">
                          {l.checks?.map((c: any, idx: number) => (
                            <div key={idx} className={c.passed ? "text-green-700" : "text-red-700"}>
                              {c.name}: {c.message}
                            </div>
                          ))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {match.tolerance && (
                <div className="text-[11px] text-gray-500 space-y-0.5">
                  <p>
                    Tolerances applied — Qty ±{match.tolerance.qty_tolerance_pct}% / {match.tolerance.qty_tolerance_abs} abs ·
                    Price ±{match.tolerance.price_tolerance_pct}% / {match.tolerance.price_tolerance_abs} abs ·
                    Total ±{match.tolerance.total_tolerance_pct}% / {match.tolerance.total_tolerance_abs} abs
                  </p>
                  <p>
                    Source:{" "}
                    <span className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-medium ${
                      match.tolerance.source === "branch_override"
                        ? "bg-blue-100 text-blue-700"
                        : match.tolerance.source === "org_default"
                          ? "bg-purple-100 text-purple-700"
                          : "bg-gray-200 text-gray-700"
                    }`}>
                      {match.tolerance.source === "branch_override"
                        ? "Branch override"
                        : match.tolerance.source === "org_default"
                          ? "Org default"
                          : "System default"}
                    </span>
                  </p>
                </div>
              )}
            </div>
          )}

          {error && <div className="text-sm text-red-600">{error}</div>}

          <div className="flex flex-col gap-2 pt-2 border-t">
            {overrideRequired && canOverride && (
              <textarea
                value={overrideReason}
                onChange={e => setOverrideReason(e.target.value)}
                placeholder="Override reason (required, min 5 chars)"
                className="w-full border rounded px-2 py-1 text-sm"
                rows={2}
              />
            )}
            {overrideRequired && !canOverride && (
              <p className="text-xs text-gray-500">Override requires the “Override Match” permission. Please contact a finance administrator.</p>
            )}
            <div className="flex gap-2">
              {match && (matchPassed || !matchApplicable) && (
                <button onClick={() => approve(false)} className="px-3 py-1.5 text-sm bg-green-600 text-white rounded">Approve</button>
              )}
              {overrideRequired && canOverride && (
                <button
                  onClick={() => approve(true)}
                  disabled={overrideReason.trim().length < 5}
                  className="px-3 py-1.5 text-sm bg-amber-600 text-white rounded disabled:opacity-40">
                  Override &amp; Approve
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {jeViewId !== null && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-4 overflow-auto"
          onClick={closeJournal}
          data-testid="journal-drilldown-overlay"
        >
          <div
            className="bg-white rounded-lg shadow-xl w-full max-w-2xl mt-16 p-5 space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex justify-between items-start">
              <h3 className="text-sm font-semibold">
                Linked Journal Entry
                {jeDetail?.entry_number && (
                  <>
                    {" — "}
                    <span className="font-mono">{jeDetail.entry_number}</span>
                  </>
                )}
                {jeDetail?.status && (
                  <span
                    className={`ml-2 px-2 py-0.5 text-xs rounded ${
                      jeDetail.status === "posted"
                        ? "bg-green-100 text-green-700"
                        : jeDetail.status === "reversed"
                          ? "bg-red-100 text-red-700"
                          : "bg-amber-100 text-amber-700"
                    }`}
                  >
                    {jeDetail.status}
                  </span>
                )}
              </h3>
              <button onClick={closeJournal} className="text-xs text-gray-500 hover:text-gray-700">Close</button>
            </div>

            {jeLoading && <p className="text-sm text-gray-400">Loading journal entry…</p>}
            {jeError && <p className="text-sm text-red-600">{jeError}</p>}

            {jeDetail && (
              <>
                <div className="text-xs text-gray-500 space-y-0.5">
                  <p>Date: {formatDate(jeDetail.entry_date)}</p>
                  {jeDetail.narration && <p>Narration: {jeDetail.narration}</p>}
                </div>
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-xs text-gray-500 border-b">
                      <th className="py-1 text-left">Account</th>
                      <th className="py-1 text-right">Debit</th>
                      <th className="py-1 text-right">Credit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {jeDetail.lines?.map((l: any) => (
                      <tr key={l.id} className="border-b">
                        <td className="py-1">{l.account_code} - {l.account_name}</td>
                        <td className="py-1 text-right">{parseFloat(l.debit_amount) > 0 ? formatINR(l.debit_amount) : ""}</td>
                        <td className="py-1 text-right">{parseFloat(l.credit_amount) > 0 ? formatINR(l.credit_amount) : ""}</td>
                      </tr>
                    ))}
                    {(!jeDetail.lines || jeDetail.lines.length === 0) && (
                      <tr><td colSpan={3} className="py-3 text-center text-gray-400">No lines recorded</td></tr>
                    )}
                  </tbody>
                  <tfoot>
                    <tr className="font-semibold">
                      <td className="py-1">Total</td>
                      <td className="py-1 text-right">{formatINR(jeDetail.total_debit)}</td>
                      <td className="py-1 text-right">{formatINR(jeDetail.total_credit)}</td>
                    </tr>
                  </tfoot>
                </table>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// Maps an immediate (high-value) override-email outcome to a small status
// pill. `sent` confirms finance leads were alerted right away; `send_failed`
// is flagged in red so they can chase it manually; the skip states explain
// why no email went out. A null/missing status (feature off, or the invoice
// predates the immediate-email path) renders as a muted dash.
const IMMEDIATE_EMAIL_PILL: Record<string, { label: string; cls: string }> = {
  sent: { label: "Email sent", cls: "bg-emerald-100 text-emerald-800" },
  send_failed: { label: "Send failed", cls: "bg-red-100 text-red-800" },
  skipped_below_threshold: { label: "Below threshold", cls: "bg-gray-100 text-gray-600" },
  skipped_no_recipients: { label: "No recipients", cls: "bg-amber-100 text-amber-800" },
  skipped_user_opted_out: { label: "All opted out", cls: "bg-amber-100 text-amber-800" },
  skipped_no_branch: { label: "No branch", cls: "bg-amber-100 text-amber-800" },
  skipped_threshold_disabled: { label: "Not configured", cls: "bg-gray-100 text-gray-600" },
  skipped_email_disabled: { label: "Email disabled", cls: "bg-gray-100 text-gray-600" },
};

function ImmediateEmailCell({
  status,
  recipientCount,
  recipients,
  sentAt,
}: {
  status: string | null;
  recipientCount: number | null;
  recipients: string[];
  sentAt: string | null;
}) {
  if (!status) {
    return <span className="text-gray-400">—</span>;
  }
  const meta = IMMEDIATE_EMAIL_PILL[status] || {
    label: status,
    cls: "bg-gray-100 text-gray-600",
  };
  const isSent = status === "sent";
  const recipientList = (recipients || []).join(", ");
  return (
    <div className="space-y-1">
      <span
        className={`inline-block px-2 py-0.5 rounded text-[11px] font-medium ${meta.cls}`}
        data-testid={`immediate-email-status-${status}`}
      >
        {meta.label}
      </span>
      {isSent && (
        <div className="text-[11px] text-gray-500" title={recipientList || undefined}>
          {recipientCount != null && (
            <div>
              {recipientCount} recipient{recipientCount === 1 ? "" : "s"}
            </div>
          )}
          {sentAt && <div>{new Date(sentAt).toLocaleString("en-IN")}</div>}
        </div>
      )}
      {status === "send_failed" && sentAt && (
        <div className="text-[11px] text-red-600">
          {new Date(sentAt).toLocaleString("en-IN")}
        </div>
      )}
    </div>
  );
}

function OverrideHistoryTab() {
  const today = new Date().toISOString().slice(0, 10);
  const ninetyAgo = new Date(Date.now() - 90 * 24 * 3600 * 1000).toISOString().slice(0, 10);
  const [filters, setFilters] = useState({ from_date: ninetyAgo, to_date: today, supplier_id: "", branch_id: "", override_by: "" });
  const { data: suppliers } = useFetch<any[]>("/api/finance/suppliers");
  const { accessToken } = useAuth();
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [pdfGroupBy, setPdfGroupBy] = useState<"none" | "supplier" | "approver">("none");
  const { data: approvers } = useFetch<{ id: number; name: string }[]>("/api/finance/reports/override-history/approvers");
  const { data: branches } = useFetch<{ id: number; name: string }[]>("/api/finance/reports/override-history/branches");
  const supplierOptions = useMemo(
    () => buildSupplierOptions(suppliers),
    [suppliers],
  );
  const branchOptions = useMemo(
    () => (branches || []).map((b) => ({ value: String(b.id), label: b.name })),
    [branches],
  );
  const approverOptions = useMemo(
    () => (approvers || []).map((a) => ({ value: String(a.id), label: a.name })),
    [approvers],
  );
  const qs = new URLSearchParams();
  if (filters.from_date) qs.set("from_date", filters.from_date);
  if (filters.to_date) qs.set("to_date", filters.to_date);
  if (filters.supplier_id) qs.set("supplier_id", filters.supplier_id);
  if (filters.branch_id) qs.set("branch_id", filters.branch_id);
  if (filters.override_by) qs.set("override_by", filters.override_by);
  const { data, loading, error } = useFetch<any>(`/api/finance/reports/override-history?${qs.toString()}`, [qs.toString()]);

  const exportFile = async (format: "csv" | "xlsx" | "pdf") => {
    setExporting(true);
    setExportError(null);
    try {
      const expQs = new URLSearchParams(qs);
      expQs.set("format", format);
      if (format === "pdf" && pdfGroupBy !== "none") expQs.set("group_by", pdfGroupBy);
      const resp = await authFetch(`${API}/api/finance/reports/override-history?${expQs.toString()}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!resp.ok) {
        let msg = `Export failed (${resp.status})`;
        try { const j = await resp.json(); if (j?.error) msg = j.error; } catch {}
        throw new Error(msg);
      }
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `override-history-${today}.${format}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (e: any) {
      setExportError(e?.message || "Export failed");
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2 items-end">
        <div>
          <label className="block text-xs text-gray-500">From</label>
          <input type="date" value={filters.from_date} onChange={e => setFilters({ ...filters, from_date: e.target.value })} className="border rounded px-2 py-1 text-sm" />
        </div>
        <div>
          <label className="block text-xs text-gray-500">To</label>
          <input type="date" value={filters.to_date} onChange={e => setFilters({ ...filters, to_date: e.target.value })} className="border rounded px-2 py-1 text-sm" />
        </div>
        <div>
          <label className="block text-xs text-gray-500" id="override-history-supplier-label">Supplier</label>
          <SearchableCombobox
            options={supplierOptions}
            value={filters.supplier_id}
            onChange={(v) => setFilters({ ...filters, supplier_id: v })}
            placeholder="All suppliers"
            allLabel="All suppliers"
            searchPlaceholder="Search suppliers…"
            emptyText="No suppliers match."
            ariaLabelledBy="override-history-supplier-label"
            testId="override-history-supplier"
          />
        </div>
        <div>
          <label className="block text-xs text-gray-500" id="override-history-branch-label">Branch</label>
          <SearchableCombobox
            options={branchOptions}
            value={filters.branch_id}
            onChange={(v) => setFilters({ ...filters, branch_id: v })}
            placeholder="All branches"
            allLabel="All branches"
            searchPlaceholder="Search branches…"
            emptyText="No branches match."
            ariaLabelledBy="override-history-branch-label"
            testId="override-history-branch"
          />
        </div>
        <div>
          <label className="block text-xs text-gray-500" id="override-history-approver-label">Approver</label>
          <SearchableCombobox
            options={approverOptions}
            value={filters.override_by}
            onChange={(v) => setFilters({ ...filters, override_by: v })}
            placeholder="All approvers"
            allLabel="All approvers"
            searchPlaceholder="Search approvers…"
            emptyText="No approvers match."
            ariaLabelledBy="override-history-approver-label"
            testId="override-history-approver"
          />
        </div>
        <button
          onClick={() => setFilters({ from_date: ninetyAgo, to_date: today, supplier_id: "", branch_id: "", override_by: "" })}
          className="px-3 py-1.5 text-sm bg-gray-100 rounded">
          Reset
        </button>
        <button
          onClick={() => exportFile("csv")}
          disabled={exporting || loading}
          className="px-3 py-1.5 text-sm bg-blue-600 text-white rounded disabled:opacity-50">
          {exporting ? "Exporting…" : "Export CSV"}
        </button>
        <button
          onClick={() => exportFile("xlsx")}
          disabled={exporting || loading}
          className="px-3 py-1.5 text-sm bg-emerald-600 text-white rounded disabled:opacity-50">
          {exporting ? "Exporting…" : "Export Excel"}
        </button>
        <div>
          <label className="block text-xs text-gray-500" htmlFor="override-history-pdf-group-by">PDF group by</label>
          <select
            id="override-history-pdf-group-by"
            data-testid="override-history-pdf-group-by"
            value={pdfGroupBy}
            onChange={(e) => setPdfGroupBy(e.target.value as "none" | "supplier" | "approver")}
            className="border rounded px-2 py-1 text-sm">
            <option value="none">No grouping</option>
            <option value="supplier">Supplier</option>
            <option value="approver">Approver</option>
          </select>
        </div>
        <button
          onClick={() => exportFile("pdf")}
          disabled={exporting || loading}
          data-testid="override-history-export-pdf"
          className="px-3 py-1.5 text-sm bg-rose-600 text-white rounded disabled:opacity-50">
          {exporting ? "Exporting…" : "Export PDF"}
        </button>
      </div>

      {exportError && <p className="text-sm text-red-600">{exportError}</p>}
      {loading && <p className="text-sm text-gray-400">Loading...</p>}
      {error && <p className="text-sm text-red-600">{error}</p>}

      {data && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
            <KPICard title="Overrides" value={String(data.totals?.count ?? 0)} sub="Invoices in window" />
            <KPICard title="Total Breach Value" value={formatINR(data.totals?.total_breach || 0)} sub="Sum of header / line breaches" />
            <KPICard title="Invoice Value" value={formatINR(data.totals?.total_invoice_amount || 0)} sub="Total invoice amount overridden" />
          </div>

          <div className="grid md:grid-cols-2 gap-4">
            <div className="bg-white border rounded-lg p-4">
              <h3 className="font-semibold text-sm mb-2">By Supplier</h3>
              <table className="w-full text-sm">
                <thead><tr className="text-xs text-gray-500 border-b"><th className="py-1 text-left">Supplier</th><th className="py-1 text-right">Overrides</th><th className="py-1 text-right">Breach</th></tr></thead>
                <tbody>
                  {data.by_supplier?.map((r: any) => (
                    <tr key={r.supplier_id} className="border-b"><td className="py-1">{r.supplier_name}</td><td className="py-1 text-right">{r.count}</td><td className="py-1 text-right font-medium">{formatINR(r.total_breach)}</td></tr>
                  ))}
                  {(!data.by_supplier || data.by_supplier.length === 0) && <tr><td colSpan={3} className="py-4 text-center text-gray-400">No overrides</td></tr>}
                </tbody>
              </table>
            </div>
            <div className="bg-white border rounded-lg p-4">
              <h3 className="font-semibold text-sm mb-2">By Approver</h3>
              <table className="w-full text-sm">
                <thead><tr className="text-xs text-gray-500 border-b"><th className="py-1 text-left">Approver</th><th className="py-1 text-right">Overrides</th><th className="py-1 text-right">Breach</th></tr></thead>
                <tbody>
                  {data.by_approver?.map((r: any) => (
                    <tr key={r.override_by} className="border-b"><td className="py-1">{r.override_by_name}</td><td className="py-1 text-right">{r.count}</td><td className="py-1 text-right font-medium">{formatINR(r.total_breach)}</td></tr>
                  ))}
                  {(!data.by_approver || data.by_approver.length === 0) && <tr><td colSpan={3} className="py-4 text-center text-gray-400">No overrides</td></tr>}
                </tbody>
              </table>
            </div>
          </div>

          <div className="bg-white border rounded-lg overflow-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-gray-50">
                <tr className="text-xs text-gray-500 uppercase">
                  <th className="px-3 py-2">Invoice</th>
                  <th className="px-3 py-2">Supplier</th>
                  <th className="px-3 py-2">Branch</th>
                  <th className="px-3 py-2">Inv Date</th>
                  <th className="px-3 py-2 text-right">Inv Total</th>
                  <th className="px-3 py-2 text-right">Breach</th>
                  <th className="px-3 py-2">Approver</th>
                  <th className="px-3 py-2">Overridden At</th>
                  <th className="px-3 py-2">Immediate Email</th>
                  <th className="px-3 py-2">Reason</th>
                </tr>
              </thead>
              <tbody>
                {data.rows?.map((r: any) => (
                  <tr key={r.id} className="border-b align-top">
                    <td className="px-3 py-2 font-mono text-xs">{r.system_reference}<div className="text-[11px] text-gray-500">{r.invoice_number}</div></td>
                    <td className="px-3 py-2">{r.supplier_name}<div className="text-[11px] text-gray-500">{r.supplier_code}</div></td>
                    <td className="px-3 py-2">{r.branch_name || (r.branch_id ? `#${r.branch_id}` : "—")}</td>
                    <td className="px-3 py-2">{formatDate(r.invoice_date)}</td>
                    <td className="px-3 py-2 text-right">{formatINR(r.total_amount)}</td>
                    <td className="px-3 py-2 text-right font-medium text-amber-700">{formatINR(r.breach_value)}</td>
                    <td className="px-3 py-2">{r.override_by_name || (r.override_by ? `User #${r.override_by}` : "—")}</td>
                    <td className="px-3 py-2">{r.override_at ? new Date(r.override_at).toLocaleString("en-IN") : "—"}</td>
                    <td className="px-3 py-2">
                      <ImmediateEmailCell
                        status={r.immediate_email_status ?? null}
                        recipientCount={r.immediate_email_recipient_count ?? null}
                        recipients={r.immediate_email_recipients ?? []}
                        sentAt={r.immediate_email_sent_at ?? null}
                      />
                    </td>
                    <td className="px-3 py-2 max-w-xs whitespace-pre-wrap text-xs text-gray-700">{r.override_reason}</td>
                  </tr>
                ))}
                {(!data.rows || data.rows.length === 0) && <tr><td colSpan={10} className="px-3 py-6 text-center text-gray-400">No overridden invoices in this window</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

function DigestHistoryTab() {
    const today = new Date().toISOString().slice(0, 10);
    const ninetyAgo = new Date(Date.now() - 90 * 24 * 3600 * 1000).toISOString().slice(0, 10);
    const [filters, setFilters] = useState({ from_date: ninetyAgo, to_date: today, branch_id: "" });
    const { data: branches } = useFetch<{ id: number; name: string }[]>(
      "/api/finance/reports/override-history/branches",
    );
    const qs = new URLSearchParams();
    if (filters.from_date) qs.set("from_date", filters.from_date);
    if (filters.to_date) qs.set("to_date", filters.to_date);
    if (filters.branch_id) qs.set("branch_id", filters.branch_id);
    qs.set("limit", "100");
    const { data, loading, error, reload } = useFetch<{ entries: any[] }>(
      `/api/finance/override-digest-log?${qs.toString()}`,
      [qs.toString()],
    );
    const { accessToken, user } = useAuth();
    const isAdmin = user?.role === "org_admin" || user?.role === "super_admin";
    const [sending, setSending] = useState(false);
    const [sendError, setSendError] = useState<string | null>(null);
    const [sendSummary, setSendSummary] = useState<string | null>(null);
    const [resendingBranch, setResendingBranch] = useState<number | null>(null);

    const entries: any[] = data?.entries || [];

    // Client-side CSV export of the rows currently loaded. The `entries`
    // array already reflects the active From/To/Branch filters (it is the
    // exact payload the table renders), so the download honours them too.
    const downloadCsvExport = () => {
      const headers = [
        "Sent",
        "Branch Name",
        "Branch Code",
        "Period",
        "Status",
        "Override Count",
        "Total Invoice Value",
        "Recipient Count",
      ];
      const rows = entries.map((r) => [
        r.sentAt ? new Date(r.sentAt).toLocaleString("en-IN") : "",
        r.branchName || (r.branchId ? `#${r.branchId}` : ""),
        r.branchCode || "",
        r.periodId,
        r.status,
        r.overrideCount,
        r.totalAmount,
        r.recipientCount,
      ]);
      downloadCsv(`override-digest-history-${today}.csv`, headers, rows);
    };

    const sendNow = async () => {
      if (!confirm("Send the weekly override digest now to every active branch's finance leads?")) return;
      setSending(true);
      setSendError(null);
      setSendSummary(null);
      try {
        const r = await authFetch(`${API}/api/finance/override-digest-log/send-now`, {
          method: "POST",
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        if (!r.ok) {
          let msg = `Send failed (${r.status})`;
          try { const j = await r.json(); if (j?.error) msg = j.error; } catch { /* noop */ }
          throw new Error(msg);
        }
        const body = await r.json();
        const results: any[] = body?.results || [];
        const sent = results.filter((x) => x.status === "sent").length;
        const skipped = results.filter((x) => String(x.status).startsWith("skipped")).length;
        const failed = results.filter((x) => x.status === "send_failed").length;
        setSendSummary(`Done. Sent ${sent}, skipped ${skipped}, failed ${failed}.`);
        reload();
      } catch (e: any) {
        setSendError(e?.message || "Send failed");
      } finally {
        setSending(false);
      }
    };

    const resendBranch = async (branchId: number, branchLabel: string) => {
      if (!confirm(`Re-send the weekly override digest now to ${branchLabel}'s finance leads?`)) return;
      setResendingBranch(branchId);
      setSendError(null);
      setSendSummary(null);
      try {
        const r = await authFetch(`${API}/api/finance/override-digest-log/send-now`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ branch_id: branchId }),
        });
        if (!r.ok) {
          let msg = `Resend failed (${r.status})`;
          try { const j = await r.json(); if (j?.error) msg = j.error; } catch { /* noop */ }
          throw new Error(msg);
        }
        const body = await r.json();
        const results: any[] = body?.results || [];
        const result = results[0];
        if (!result) {
          setSendSummary(`No active branch matched ${branchLabel}; nothing was sent.`);
        } else {
          setSendSummary(`${branchLabel}: ${result.status}.`);
        }
        reload();
      } catch (e: any) {
        setSendError(e?.message || "Resend failed");
      } finally {
        setResendingBranch(null);
      }
    };

    const statusBadge = (s: string) => {
      const m: Record<string, string> = {
        sent: "bg-emerald-100 text-emerald-800",
        skipped_no_overrides: "bg-gray-100 text-gray-700",
        skipped_no_recipients: "bg-amber-100 text-amber-800",
        skipped_already_sent: "bg-blue-100 text-blue-800",
        skipped_email_disabled: "bg-amber-100 text-amber-800",
        send_failed: "bg-red-100 text-red-800",
      };
      return m[s] || "bg-gray-100 text-gray-700";
    };

    return (
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2 items-end">
          <div>
            <label className="block text-xs text-gray-500">From</label>
            <input
              type="date"
              value={filters.from_date}
              onChange={(e) => setFilters({ ...filters, from_date: e.target.value })}
              className="border rounded px-2 py-1 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs text-gray-500">To</label>
            <input
              type="date"
              value={filters.to_date}
              onChange={(e) => setFilters({ ...filters, to_date: e.target.value })}
              className="border rounded px-2 py-1 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs text-gray-500" id="ack-history-branch-label">Branch</label>
            <SearchableCombobox
              options={(branches || []).map((b) => ({ value: String(b.id), label: b.name }))}
              value={filters.branch_id}
              onChange={(v) => setFilters({ ...filters, branch_id: v })}
              placeholder="All branches"
              allLabel="All branches"
              searchPlaceholder="Search branches…"
              emptyText="No branches match."
              ariaLabelledBy="ack-history-branch-label"
            />
          </div>
          <button
            onClick={() =>
              setFilters({ from_date: ninetyAgo, to_date: today, branch_id: "" })
            }
            className="px-3 py-1.5 text-sm bg-gray-100 rounded"
          >
            Reset
          </button>
          <button
            onClick={() => reload()}
            disabled={loading}
            className="px-3 py-1.5 text-sm bg-gray-100 rounded disabled:opacity-50"
          >
            Refresh
          </button>
          <button
            onClick={downloadCsvExport}
            disabled={loading || entries.length === 0}
            className="px-3 py-1.5 text-sm bg-gray-100 rounded disabled:opacity-50"
            title="Download the digest history (current filters) as CSV"
          >
            Download CSV
          </button>
          {isAdmin && (
            <button
              onClick={sendNow}
              disabled={sending}
              className="ml-auto px-3 py-1.5 text-sm bg-blue-600 text-white rounded disabled:opacity-50"
              title="Send the weekly override digest now (admin only)"
            >
              {sending ? "Sending…" : "Send now"}
            </button>
          )}
        </div>

        {sendError && <p className="text-sm text-red-600">{sendError}</p>}
        {sendSummary && <p className="text-sm text-emerald-700">{sendSummary}</p>}
        {loading && <p className="text-sm text-gray-400">Loading...</p>}
        {error && <p className="text-sm text-red-600">{error}</p>}

        {data && (
          <div className="bg-white border rounded-lg overflow-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-gray-50">
                <tr className="text-xs text-gray-500 uppercase">
                  <th className="px-3 py-2">Sent</th>
                  <th className="px-3 py-2">Branch</th>
                  <th className="px-3 py-2">Period</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2 text-right">Overrides</th>
                  <th className="px-3 py-2 text-right">Total Invoice Value</th>
                  <th className="px-3 py-2 text-right">Recipients</th>
                  {isAdmin && <th className="px-3 py-2 text-right">Action</th>}
                </tr>
              </thead>
              <tbody>
                {data.entries?.map((r) => {
                  const branchLabel =
                    r.branchName || (r.branchId ? `#${r.branchId}` : "this branch");
                  return (
                  <tr key={`${r.branchId}-${r.periodId}`} className="border-b align-top">
                    <td className="px-3 py-2 whitespace-nowrap">
                      {r.sentAt ? new Date(r.sentAt).toLocaleString("en-IN") : "—"}
                    </td>
                    <td className="px-3 py-2">
                      {r.branchName || (r.branchId ? `#${r.branchId}` : "—")}
                      {r.branchCode && (
                        <div className="text-[11px] text-gray-500">{r.branchCode}</div>
                      )}
                    </td>
                    <td className="px-3 py-2 font-mono text-xs">{r.periodId}</td>
                    <td className="px-3 py-2">
                      <span className={`inline-block px-2 py-0.5 rounded text-xs ${statusBadge(r.status)}`}>
                        {r.status}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right">{r.overrideCount}</td>
                    <td className="px-3 py-2 text-right">{formatINR(r.totalAmount)}</td>
                    <td className="px-3 py-2 text-right">{r.recipientCount}</td>
                    {isAdmin && (
                      <td className="px-3 py-2 text-right whitespace-nowrap">
                        {r.branchId != null ? (
                          <button
                            onClick={() => resendBranch(r.branchId, branchLabel)}
                            disabled={resendingBranch != null}
                            className="px-2 py-1 text-xs bg-blue-600 text-white rounded disabled:opacity-50"
                            title={`Re-send the weekly override digest to ${branchLabel} only`}
                          >
                            {resendingBranch === r.branchId ? "Resending…" : "Resend"}
                          </button>
                        ) : (
                          <span className="text-gray-300">—</span>
                        )}
                      </td>
                    )}
                  </tr>
                  );
                })}
                {(!data.entries || data.entries.length === 0) && (
                  <tr>
                    <td colSpan={isAdmin ? 8 : 7} className="px-3 py-6 text-center text-gray-400">
                      No digest sends recorded in this window.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  }

interface AckAlertEntry {
  code: string;
  title: string;
  severity: string;
  payload: Record<string, any>;
  resolvedAt: string | null;
  resolvedBy: number | null;
  resolvedByUsername: string | null;
}

const ACK_PAGE_SIZE = 25;

function AckHistoryTab() {
  const [kind, setKind] = useState<string>("ap_invoice_override");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);

  // Debounce the free-text search so we aren't refetching on every keystroke.
  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(0);
    }, 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  const qs = new URLSearchParams();
  if (kind) qs.set("kind", kind);
  if (search) qs.set("search", search);
  qs.set("limit", String(ACK_PAGE_SIZE));
  qs.set("offset", String(page * ACK_PAGE_SIZE));

  const { data, loading, error, reload } = useFetch<{
    entries: AckAlertEntry[];
    limit: number;
    offset: number;
    hasMore: boolean;
  }>(`/api/notifications/admin-alerts/history?${qs.toString()}`, [qs.toString()]);

  const entries = data?.entries ?? [];
  const hasMore = data?.hasMore ?? false;

  const severityBadge = (s: string) => {
    const m: Record<string, string> = {
      critical: "bg-red-100 text-red-800",
      warning: "bg-amber-100 text-amber-800",
      info: "bg-blue-100 text-blue-800",
    };
    return m[s] || "bg-gray-100 text-gray-700";
  };

  return (
    <div className="space-y-4" data-testid="ack-history-tab">
      <div className="bg-blue-50 border border-blue-200 rounded p-3">
        <p className="text-sm text-blue-900 font-medium">Acknowledged alert history</p>
        <p className="text-xs text-blue-800">
          A permanent audit trail of admin alerts that were cleared — most usefully three-way-match
          invoice overrides — showing who acknowledged each one and when. Scoped to your organisation.
        </p>
      </div>

      <div className="flex flex-wrap gap-2 items-end">
        <div>
          <label className="block text-xs text-gray-500">Type</label>
          <select
            value={kind}
            onChange={(e) => { setKind(e.target.value); setPage(0); }}
            className="border rounded px-2 py-1 text-sm min-w-[200px]"
            data-testid="ack-history-kind"
          >
            <option value="ap_invoice_override">Invoice overrides</option>
            <option value="">All alert types</option>
          </select>
        </div>
        <div className="flex-1 min-w-[200px]">
          <label className="block text-xs text-gray-500">Search</label>
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Code, title, or who acknowledged…"
            className="border rounded px-2 py-1 text-sm w-full"
            data-testid="ack-history-search"
          />
        </div>
        <button
          onClick={() => { setKind("ap_invoice_override"); setSearchInput(""); setSearch(""); setPage(0); }}
          className="px-3 py-1.5 text-sm bg-gray-100 rounded"
        >
          Reset
        </button>
        <button
          onClick={() => reload()}
          disabled={loading}
          className="px-3 py-1.5 text-sm bg-gray-100 rounded disabled:opacity-50"
        >
          Refresh
        </button>
      </div>

      {loading && <p className="text-sm text-gray-400">Loading...</p>}
      {error && <p className="text-sm text-red-600">{error}</p>}

      {data && (
        <div className="bg-white border rounded-lg overflow-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-gray-50">
              <tr className="text-xs text-gray-500 uppercase">
                <th className="px-3 py-2">Acknowledged</th>
                <th className="px-3 py-2">By</th>
                <th className="px-3 py-2">Severity</th>
                <th className="px-3 py-2">Alert</th>
                <th className="px-3 py-2">Code</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((r) => (
                <tr key={r.code} className="border-b align-top" data-testid={`ack-history-row-${r.code}`}>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {r.resolvedAt ? new Date(r.resolvedAt).toLocaleString("en-IN") : "—"}
                  </td>
                  <td className="px-3 py-2">
                    {r.resolvedByUsername
                      ? <span className="font-medium">{r.resolvedByUsername}</span>
                      : r.resolvedBy
                        ? <span className="text-gray-600">User #{r.resolvedBy}</span>
                        : <span className="text-gray-400 italic">system</span>}
                  </td>
                  <td className="px-3 py-2">
                    <span className={`inline-block px-2 py-0.5 rounded text-xs ${severityBadge(r.severity)}`}>
                      {r.severity}
                    </span>
                  </td>
                  <td className="px-3 py-2">{r.title}</td>
                  <td className="px-3 py-2 font-mono text-[11px] text-gray-500 break-all">{r.code}</td>
                </tr>
              ))}
              {entries.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-3 py-6 text-center text-gray-400">
                    No acknowledged alerts found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {(page > 0 || hasMore) && (
        <div className="flex items-center justify-between">
          <button
            onClick={() => setPage((p) => Math.max(0, p - 1))}
            disabled={page === 0 || loading}
            className="px-3 py-1.5 text-sm bg-gray-100 rounded disabled:opacity-50"
            data-testid="ack-history-prev"
          >
            Previous
          </button>
          <span className="text-xs text-gray-500">Page {page + 1}</span>
          <button
            onClick={() => setPage((p) => p + 1)}
            disabled={!hasMore || loading}
            className="px-3 py-1.5 text-sm bg-gray-100 rounded disabled:opacity-50"
            data-testid="ack-history-next"
          >
            Next
          </button>
        </div>
      )}
    </div>
  );
}

interface OverrideDigestRecentSend {
  branchId: number;
  branchName: string | null;
  branchCode: string | null;
  sentAt: string;
  recipientCount: number;
  overrideCount: number;
}

interface OverrideDigestSettings {
  enabled: boolean;
  hourOfDay: number;
  minuteOfHour: number;
  dayOfWeek: number;
  timezone: string;
  emailEmptyWeeks: boolean;
  updatedAt: string | null;
  smtpConfigured?: boolean;
  /** Strictly-future next fire time (ISO), or null when the digest is paused. */
  nextSendAt?: string | null;
  /** Most recent actual send per branch, newest first. */
  recentSends?: OverrideDigestRecentSend[];
}

type OverrideRecipientDropReason = "empty" | "malformed" | "duplicate" | "cap";

interface OverrideDroppedRecipient {
  value: string;
  reason: OverrideRecipientDropReason;
}

interface OverrideRecipientValidationReport {
  accepted: string[];
  dropped: OverrideDroppedRecipient[];
}

interface OverrideDigestBranchRecipients {
  branchId: number;
  branchName: string | null;
  branchCode: string | null;
  emails: string[];
}

interface OverrideDigestRecipients {
  global: string[];
  branches: OverrideDigestBranchRecipients[];
}

const OVERRIDE_RECIPIENT_DROP_LABELS: Record<
  OverrideRecipientDropReason,
  string
> = {
  empty: "empty",
  malformed: "invalid email",
  duplicate: "duplicate",
  cap: "over the 50-address limit",
};

const DIGEST_TIMEZONES = [
  "UTC",
  "America/New_York",
  "America/Chicago",
  "America/Los_Angeles",
  "America/Sao_Paulo",
  "Europe/London",
  "Europe/Berlin",
  "Europe/Paris",
  "Africa/Johannesburg",
  "Asia/Dubai",
  "Asia/Kolkata",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Australia/Sydney",
];

const DIGEST_WEEKDAYS = [
  { value: 0, label: "Sunday" },
  { value: 1, label: "Monday" },
  { value: 2, label: "Tuesday" },
  { value: 3, label: "Wednesday" },
  { value: 4, label: "Thursday" },
  { value: 5, label: "Friday" },
  { value: 6, label: "Saturday" },
];

function parseRecipientText(text: string): string[] {
  return text
    .split(/[\s,;\n]+/)
    .map(s => s.trim())
    .filter(Boolean);
}

function OverrideDigestRecipientsEditor() {
  const { accessToken } = useAuth();
  const { data, loading, error, reload } = useFetch<OverrideDigestRecipients>(
    "/api/admin/finance-override-digest-recipients",
  );

  const [globalText, setGlobalText] = useState("");
  const [globalDirty, setGlobalDirty] = useState(false);
  const [selectedBranch, setSelectedBranch] = useState<number | null>(null);
  const [branchText, setBranchText] = useState("");
  const [branchDirty, setBranchDirty] = useState(false);
  const [savingScope, setSavingScope] = useState<"global" | "branch" | null>(
    null,
  );
  const [msg, setMsg] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [report, setReport] = useState<OverrideRecipientValidationReport | null>(
    null,
  );

  useEffect(() => {
    if (!data) return;
    setGlobalText((data.global ?? []).join(", "));
    setGlobalDirty(false);
    setReport(null);
    // Default to the first branch in scope and load its list.
    const first = data.branches?.[0] ?? null;
    setSelectedBranch(prev => {
      const next =
        prev != null && data.branches.some(b => b.branchId === prev)
          ? prev
          : first?.branchId ?? null;
      const branch = data.branches.find(b => b.branchId === next) ?? null;
      setBranchText((branch?.emails ?? []).join(", "));
      setBranchDirty(false);
      return next;
    });
  }, [data]);

  const onSelectBranch = (id: number) => {
    setSelectedBranch(id);
    const branch = data?.branches.find(b => b.branchId === id) ?? null;
    setBranchText((branch?.emails ?? []).join(", "));
    setBranchDirty(false);
    setReport(null);
  };

  const save = async (scope: "global" | "branch") => {
    if (!data) return;
    setSavingScope(scope);
    setMsg(null);
    setErrMsg(null);
    setReport(null);
    try {
      const body =
        scope === "global"
          ? { scope, emails: parseRecipientText(globalText) }
          : {
              scope,
              branchId: selectedBranch,
              emails: parseRecipientText(branchText),
            };
      const r = await authFetch(
        `${API}/api/admin/finance-override-digest-recipients`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify(body),
        },
      );
      if (!r.ok) {
        let m = `Failed to save (HTTP ${r.status})`;
        try {
          const j = await r.json();
          if (j?.error) m = j.error;
        } catch {}
        throw new Error(m);
      }
      const res = (await r.json()) as {
        report?: OverrideRecipientValidationReport;
      };
      const rep = res.report ?? null;
      setReport(rep);
      if (rep && rep.dropped.length > 0) {
        setMsg(
          `Saved ${rep.accepted.length} recipient${rep.accepted.length === 1 ? "" : "s"}; ${rep.dropped.length} skipped.`,
        );
      } else {
        setMsg("Recipients saved.");
      }
      if (scope === "global") setGlobalDirty(false);
      else setBranchDirty(false);
      reload();
    } catch (e: any) {
      setErrMsg(e?.message || "Save failed");
    } finally {
      setSavingScope(null);
    }
  };

  if (loading)
    return <p className="text-sm text-gray-400">Loading recipients…</p>;
  if (error) return <p className="text-sm text-red-600">{error}</p>;
  if (!data) return null;

  return (
    <div
      className="bg-white border rounded-lg p-4 space-y-5"
      data-testid="override-digest-recipients"
    >
      <div>
        <h3 className="font-semibold text-base">Digest recipients</h3>
        <p className="text-xs text-gray-500 mt-1">
          Add or remove people who receive the weekly override digest without a
          redeploy. These addresses are sent <em>in addition</em> to each
          branch's finance leads. Separate addresses with commas, spaces, or new
          lines. Invalid addresses are skipped and reported back to you.
        </p>
      </div>

      <div className="space-y-2">
        <label className="block text-sm font-medium text-gray-700">
          Always include (all branches)
        </label>
        <textarea
          className="border rounded px-2 py-1 text-sm w-full font-mono"
          rows={3}
          placeholder="ops@hospital.com, finance-team@hospital.com"
          value={globalText}
          onChange={e => {
            setGlobalText(e.target.value);
            setGlobalDirty(true);
            setReport(null);
          }}
          data-testid="override-digest-global-recipients"
        />
        <div>
          <button
            onClick={() => save("global")}
            disabled={!globalDirty || savingScope !== null}
            className="px-3 py-1.5 text-sm bg-blue-600 text-white rounded disabled:opacity-50"
            data-testid="override-digest-global-save"
          >
            {savingScope === "global" ? "Saving…" : "Save global list"}
          </button>
        </div>
      </div>

      <div className="border-t pt-4 space-y-2">
        <label className="block text-sm font-medium text-gray-700">
          Per-branch recipients
        </label>
        {data.branches.length === 0 ? (
          <p className="text-xs text-gray-500">
            No branches available in your scope.
          </p>
        ) : (
          <>
            <select
              className="border rounded px-2 py-1 text-sm w-full"
              value={selectedBranch == null ? "" : String(selectedBranch)}
              onChange={e => onSelectBranch(parseInt(e.target.value, 10))}
              data-testid="override-digest-branch-select"
            >
              {data.branches.map(b => (
                <option key={b.branchId} value={b.branchId}>
                  {b.branchName ?? `Branch #${b.branchId}`}
                  {b.branchCode ? ` (${b.branchCode})` : ""}
                  {b.emails.length > 0 ? ` — ${b.emails.length}` : ""}
                </option>
              ))}
            </select>
            <textarea
              className="border rounded px-2 py-1 text-sm w-full font-mono"
              rows={3}
              placeholder="branch-finance@hospital.com"
              value={branchText}
              onChange={e => {
                setBranchText(e.target.value);
                setBranchDirty(true);
                setReport(null);
              }}
              data-testid="override-digest-branch-recipients"
            />
            <div>
              <button
                onClick={() => save("branch")}
                disabled={
                  !branchDirty || selectedBranch == null || savingScope !== null
                }
                className="px-3 py-1.5 text-sm bg-blue-600 text-white rounded disabled:opacity-50"
                data-testid="override-digest-branch-save"
              >
                {savingScope === "branch" ? "Saving…" : "Save branch list"}
              </button>
            </div>
          </>
        )}
      </div>

      {msg && <p className="text-sm text-emerald-700">{msg}</p>}
      {errMsg && <p className="text-sm text-red-600">{errMsg}</p>}
      {report && report.dropped.length > 0 && (
        <div
          className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-3 py-2"
          data-testid="override-digest-recipients-dropped"
        >
          <p className="font-medium">Skipped entries:</p>
          <ul className="list-disc ml-4 mt-1 space-y-0.5">
            {report.dropped.map((d, i) => (
              <li key={`${d.value}-${i}`}>
                <span className="font-mono">{d.value || "(blank)"}</span> —{" "}
                {OVERRIDE_RECIPIENT_DROP_LABELS[d.reason]}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function OverrideDigestSettingsTab() {
  const { accessToken } = useAuth();
  const { data, loading, error, reload } = useFetch<OverrideDigestSettings>(
    "/api/admin/finance-override-digest-settings",
  );
  const [form, setForm] = useState<Partial<OverrideDigestSettings>>({});
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [saveErr, setSaveErr] = useState<string | null>(null);

  useEffect(() => {
    if (data) setForm({});
  }, [data]);

  const merged: OverrideDigestSettings | null = data
    ? { ...data, ...form }
    : null;
  const dirty = Object.keys(form).length > 0;

  const handleSave = async () => {
    if (!dirty || !merged) return;
    setSaving(true);
    setSaveMsg(null);
    setSaveErr(null);
    try {
      const body = {
        enabled: merged.enabled,
        hourOfDay: merged.hourOfDay,
        minuteOfHour: merged.minuteOfHour,
        dayOfWeek: merged.dayOfWeek,
        timezone: merged.timezone,
        emailEmptyWeeks: merged.emailEmptyWeeks,
      };
      const r = await authFetch(
        `${API}/api/admin/finance-override-digest-settings`,
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify(body),
        },
      );
      if (!r.ok) {
        let msg = `Failed to save (HTTP ${r.status})`;
        try {
          const j = await r.json();
          if (j?.error) msg = j.error;
        } catch {}
        throw new Error(msg);
      }
      setSaveMsg("Settings saved. The scheduler will pick them up within a minute.");
      reload();
    } catch (e: any) {
      setSaveErr(e?.message || "Save failed");
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <p className="text-sm text-gray-400">Loading…</p>;
  if (error) return <p className="text-sm text-red-600">{error}</p>;
  if (!merged) return null;

  return (
    <div className="space-y-4 max-w-3xl" data-testid="override-digest-settings">
      <div className="bg-white border rounded-lg p-4 space-y-4">
        <div>
          <h3 className="font-semibold text-base">Weekly Override Digest</h3>
          <p className="text-xs text-gray-500 mt-1">
            Choose when finance leads receive the weekly three-way-match
            override email per branch. Changes take effect within a minute —
            no redeploy required. Turn the digest off to silence the
            scheduler without losing your saved cadence.
          </p>
        </div>

        {merged.smtpConfigured === false && (
          <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-3 py-2">
            SMTP is not configured on this server, so emails will be skipped
            even when scheduled. Configure SMTP credentials and a "from"
            address to deliver digests.
          </div>
        )}

        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={merged.enabled}
            onChange={e => setForm(p => ({ ...p, enabled: e.target.checked }))}
            data-testid="override-digest-enabled"
          />
          <span>
            <span className="font-medium">Enable weekly digest emails</span>
            <span className="block text-xs text-gray-500">
              When unchecked, the scheduler is a no-op. Your saved day, hour,
              and timezone are preserved.
            </span>
          </span>
        </label>

        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={merged.emailEmptyWeeks}
            onChange={e =>
              setForm(p => ({ ...p, emailEmptyWeeks: e.target.checked }))
            }
            data-testid="override-digest-email-empty-weeks"
          />
          <span>
            <span className="font-medium">
              Email even on weeks with no overrides
            </span>
            <span className="block text-xs text-gray-500">
              When unchecked (default), branches with zero overrides for the
              week are skipped — no email is sent, but the run is still recorded
              in the digest history for audit ("no news is good news"). Check
              this to receive an empty "no overrides" pack every week.
            </span>
          </span>
        </label>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs text-gray-500 mb-1">Day of week</label>
            <select
              className="border rounded px-2 py-1 text-sm w-full"
              value={String(merged.dayOfWeek)}
              onChange={e =>
                setForm(p => ({ ...p, dayOfWeek: parseInt(e.target.value, 10) }))
              }
              data-testid="override-digest-day"
            >
              {DIGEST_WEEKDAYS.map(d => (
                <option key={d.value} value={d.value}>
                  {d.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs text-gray-500 mb-1">Timezone</label>
            <select
              className="border rounded px-2 py-1 text-sm w-full"
              value={merged.timezone}
              onChange={e => setForm(p => ({ ...p, timezone: e.target.value }))}
              data-testid="override-digest-timezone"
            >
              {DIGEST_TIMEZONES.map(tz => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
              {!DIGEST_TIMEZONES.includes(merged.timezone) && (
                <option value={merged.timezone}>{merged.timezone}</option>
              )}
            </select>
          </div>

          <div>
            <label className="block text-xs text-gray-500 mb-1">Hour (0–23)</label>
            <input
              type="number"
              min={0}
              max={23}
              className="border rounded px-2 py-1 text-sm w-full"
              value={merged.hourOfDay}
              onChange={e =>
                setForm(p => ({
                  ...p,
                  hourOfDay: Math.max(0, Math.min(23, parseInt(e.target.value || "0", 10) || 0)),
                }))
              }
              data-testid="override-digest-hour"
            />
          </div>

          <div>
            <label className="block text-xs text-gray-500 mb-1">Minute (0–59)</label>
            <input
              type="number"
              min={0}
              max={59}
              className="border rounded px-2 py-1 text-sm w-full"
              value={merged.minuteOfHour}
              onChange={e =>
                setForm(p => ({
                  ...p,
                  minuteOfHour: Math.max(0, Math.min(59, parseInt(e.target.value || "0", 10) || 0)),
                }))
              }
              data-testid="override-digest-minute"
            />
          </div>
        </div>

        <p className="text-xs text-gray-500">
          The digest fires once per week at{" "}
          <span className="font-mono">
            {String(merged.hourOfDay).padStart(2, "0")}:
            {String(merged.minuteOfHour).padStart(2, "0")}
          </span>{" "}
          on{" "}
          {DIGEST_WEEKDAYS.find(d => d.value === merged.dayOfWeek)?.label ?? "Monday"} in{" "}
          <span className="font-mono">{merged.timezone}</span>.
          {merged.updatedAt && (
            <>
              {" "}Last updated {formatDateTime(merged.updatedAt)}.
            </>
          )}
        </p>

        <div
          className="rounded border border-blue-100 bg-blue-50 px-3 py-2 text-sm"
          data-testid="override-digest-next-send"
        >
          <span className="font-medium text-blue-900">Next scheduled send: </span>
          {!merged.enabled ? (
            <span className="text-gray-600">
              Paused — enable the digest to resume the schedule.
            </span>
          ) : dirty ? (
            <span className="text-gray-600">
              Save your changes to see the updated next send time.
            </span>
          ) : merged.nextSendAt ? (
            <span className="text-blue-900">
              {formatDateTimeInZone(merged.nextSendAt, merged.timezone)}
              <span className="text-gray-600">
                {" "}
                (your local time: {formatDateTime(merged.nextSendAt)})
              </span>
            </span>
          ) : (
            <span className="text-gray-600">Not scheduled.</span>
          )}
        </div>

        <div className="space-y-1" data-testid="override-digest-last-sent">
          <h4 className="text-sm font-medium text-gray-700">Last sent</h4>
          {merged.recentSends && merged.recentSends.length > 0 ? (
            <ul className="text-xs text-gray-600 space-y-1">
              {merged.recentSends.map(s => (
                <li
                  key={s.branchId}
                  className="flex flex-wrap items-baseline gap-x-2"
                >
                  <span className="font-medium text-gray-800">
                    {s.branchName ?? `Branch #${s.branchId}`}
                    {s.branchCode ? ` (${s.branchCode})` : ""}
                  </span>
                  <span>{formatDateTime(s.sentAt)}</span>
                  <span className="text-gray-400">·</span>
                  <span>
                    {s.recipientCount} recipient
                    {s.recipientCount === 1 ? "" : "s"}
                  </span>
                  <span className="text-gray-400">·</span>
                  <span>
                    {s.overrideCount} override
                    {s.overrideCount === 1 ? "" : "s"}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-gray-500">
              No digest emails have been sent yet.
            </p>
          )}
        </div>

        {saveMsg && <p className="text-sm text-emerald-700">{saveMsg}</p>}
        {saveErr && <p className="text-sm text-red-600">{saveErr}</p>}

        <div className="flex flex-wrap gap-2 pt-2">
          <button
            onClick={handleSave}
            disabled={!dirty || saving}
            className="px-3 py-1.5 text-sm bg-blue-600 text-white rounded disabled:opacity-50"
            data-testid="override-digest-save"
          >
            {saving ? "Saving…" : "Save settings"}
          </button>
        </div>
      </div>

      <OverrideDigestRecipientsEditor />
    </div>
  );
}

// Task #846: preview dialog listing every settlement that "Void & reverse all
// settlements" will reverse, with the running totals (cash to recover, supplier
// outstanding to restore) shown before the operator types a reason and confirms.
function VoidReversePreviewDialog({
  detail,
  reason,
  onReasonChange,
  busy,
  onCancel,
  onConfirm,
}: {
  detail: any;
  reason: string;
  onReasonChange: (v: string) => void;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const settlements: any[] = detail.advance_settlements_detail || [];
  // Supplier outstanding to restore = sum of every settlement that gets reversed
  // (settling had reduced the supplier's outstanding by exactly this much).
  const outstandingToRestore = settlements.reduce((s, x) => s + Number(x.amount || 0), 0);
  // Cash to recover = the net cash originally paid out on the advance, which the
  // reversal of the original advance journal puts back into bank/cash.
  const cashToRecover = Number(
    detail.net_amount ?? (Number(detail.gross_amount || 0) - Number(detail.tds_amount || 0)),
  );
  const reasonValid = reason.trim().length >= 5;
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-4 overflow-auto"
      onClick={onCancel}
      data-testid="void-reverse-overlay"
    >
      <div
        className="bg-white rounded-lg shadow-xl w-full max-w-2xl mt-12 p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex justify-between items-start">
          <div>
            <h3 className="text-sm font-semibold text-red-700">
              Void &amp; reverse {settlements.length} settlement{settlements.length === 1 ? "" : "s"}
            </h3>
            <p className="text-xs text-gray-500 mt-0.5">
              Advance <span className="font-mono">{detail.payment_number}</span> · {detail.supplier_name}
            </p>
          </div>
          <button onClick={onCancel} className="text-xs text-gray-500 hover:text-gray-700">Close</button>
        </div>

        <p className="text-xs text-gray-600">
          Review the settlements below. Confirming reverses each settlement journal (newest
          first), restores every linked invoice's outstanding balance, then reverses the
          original advance journal — all in one transaction. This cannot be undone.
        </p>

        <div className="border rounded-lg overflow-auto max-h-72">
          <table className="w-full text-sm" data-testid="void-reverse-settlements">
            <thead className="bg-gray-50">
              <tr className="text-xs text-gray-500 border-b">
                <th className="px-3 py-2 text-left">When</th>
                <th className="px-3 py-2 text-left">Invoice</th>
                <th className="px-3 py-2 text-right">Amount</th>
                <th className="px-3 py-2 text-left">Source Journal</th>
              </tr>
            </thead>
            <tbody>
              {settlements.map((s: any, i: number) => (
                <tr key={i} className="border-b" data-testid={`void-reverse-row-${i}`}>
                  <td className="px-3 py-2 text-xs">{s.settled_at ? formatDateTime(s.settled_at) : "—"}</td>
                  <td className="px-3 py-2 font-mono text-xs">
                    {s.invoice?.invoice_number || s.invoice?.system_reference || `#${s.invoice_id}`}
                  </td>
                  <td className="px-3 py-2 text-right">{formatINR(s.amount)}</td>
                  <td className="px-3 py-2 font-mono text-xs text-gray-600">
                    {s.journal_entry_number || (s.journal_entry_id ? `JE #${s.journal_entry_id}` : "—")}
                  </td>
                </tr>
              ))}
              {settlements.length === 0 && (
                <tr><td colSpan={4} className="px-3 py-4 text-center text-gray-400 text-xs">No settlements to reverse.</td></tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3">
            <p className="text-xs text-emerald-700">Cash to recover</p>
            <p className="text-lg font-semibold text-emerald-800" data-testid="void-reverse-cash">{formatINR(cashToRecover)}</p>
          </div>
          <div className="bg-amber-50 border border-amber-200 rounded-lg p-3">
            <p className="text-xs text-amber-700">Supplier outstanding to restore</p>
            <p className="text-lg font-semibold text-amber-800" data-testid="void-reverse-outstanding">{formatINR(outstandingToRestore)}</p>
          </div>
        </div>

        <div>
          <label className="block text-xs text-gray-600 mb-1">Reason for voiding (min 5 characters)</label>
          <textarea
            value={reason}
            onChange={(e) => onReasonChange(e.target.value)}
            rows={2}
            className="w-full border rounded px-2 py-1.5 text-sm"
            placeholder="e.g. Settled against the wrong invoices — reversing to redo"
            data-testid="input-void-reverse-reason"
          />
        </div>

        <div className="flex justify-end gap-2">
          <button
            onClick={onCancel}
            disabled={busy}
            className="px-3 py-1.5 text-sm border rounded text-gray-700 disabled:opacity-40"
            data-testid="button-void-reverse-cancel"
          >
            Cancel
          </button>
          <button
            onClick={onConfirm}
            disabled={busy || !reasonValid}
            className="px-3 py-1.5 text-sm bg-red-700 text-white rounded disabled:opacity-40"
            data-testid="button-void-reverse-confirm"
          >
            {busy ? "Reversing…" : "Confirm void & reverse"}
          </button>
        </div>
      </div>
    </div>
  );
}

function VendorPaymentsTab() {
  const { data: payments, reload } = useFetch<any[]>("/api/finance/vendor-payments");
  const [viewId, setViewId] = useState<number | null>(null);
  const { data: detail, reload: reloadDetail } = useFetch<any>(viewId ? `/api/finance/vendor-payments/${viewId}` : "", [viewId]);
  const { data: suppliers } = useFetch<any[]>("/api/finance/suppliers");
  const { data: accounts } = useFetch<any[]>("/api/finance/accounts");
  const { data: openInvoices } = useFetch<any[]>(viewId && detail?.is_advance && detail?.status === "approved" ? `/api/finance/purchase-invoices?supplier_id=${detail.supplier_id}&status=approved` : "", [viewId, detail?.id, detail?.status]);
  const { accessToken } = useAuth();
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Task #845: drill into any journal entry (e.g. a reversal in the void chain).
  const [jeViewId, setJeViewId] = useState<number | null>(null);
  const [jeDetail, setJeDetail] = useState<any>(null);
  const [jeError, setJeError] = useState<string | null>(null);
  const [jeLoading, setJeLoading] = useState(false);
  const jeRequestId = useRef(0);
  const openJournal = async (id: number) => {
    const reqId = ++jeRequestId.current;
    setJeViewId(id);
    setJeDetail(null);
    setJeError(null);
    setJeLoading(true);
    try {
      const r = await authFetch(`${API}/api/finance/journals/${id}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (jeRequestId.current !== reqId) return;
      if (r.ok) setJeDetail(await r.json());
      else if (r.status === 404) setJeError("Journal entry not found.");
      else if (r.status === 403) setJeError("This journal entry is outside your branch scope.");
      else setJeError(`Failed to load journal entry (${r.status})`);
    } catch (e: any) {
      if (jeRequestId.current !== reqId) return;
      setJeError(e?.message || "network error");
    } finally {
      if (jeRequestId.current === reqId) setJeLoading(false);
    }
  };
  const closeJournal = () => {
    setJeViewId(null);
    setJeDetail(null);
    setJeError(null);
    setJeLoading(false);
  };

  // Task #158: advance-payment creation form (no invoice allocations).
  const todayIso = new Date().toISOString().slice(0, 10);
  const [showAdvForm, setShowAdvForm] = useState(false);
  const [advForm, setAdvForm] = useState({
    supplier_id: "", payment_date: todayIso, payment_mode: "neft",
    bank_account_id: "", gross_amount: "", tds_amount: "0",
    utr_number: "", cheque_number: "", cheque_date: "", notes: "",
  });
  const bankCashAccounts = (accounts || []).filter((a: any) =>
    ["cash", "bank"].includes(String(a.account_subtype || "").toLowerCase()),
  );

  const approve = async (id: number) => {
    setBusy(true); setErrorMsg(null);
    const r = await authFetch(`${API}/api/finance/vendor-payments/${id}/approve`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    setBusy(false);
    if (!r.ok) {
      try { const j = await r.json(); setErrorMsg(`${j.error || "Approval failed"}${j.details ? ": " + j.details.join("; ") : ""}`); }
      catch { setErrorMsg("Approval failed"); }
      return;
    }
    reload(); reloadDetail();
  };

  const voidPayment = async (id: number) => {
    const reason = window.prompt("Reason for voiding this payment? (min 5 chars)");
    if (!reason || reason.trim().length < 5) return;
    setBusy(true); setErrorMsg(null);
    const r = await authFetch(`${API}/api/finance/vendor-payments/${id}/void`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ reason }),
    });
    setBusy(false);
    if (!r.ok) {
      try { const j = await r.json(); setErrorMsg(j.error || "Void failed"); }
      catch { setErrorMsg("Void failed"); }
      return;
    }
    reload(); reloadDetail();
  };

  // Task #780 / #846: void an advance AND auto-reverse every settlement journal
  // it produced, in one transaction. Only offered for advances that already
  // have settlements. Task #846 replaces the old confirm/prompt pair with a
  // styled preview dialog that lists every settlement that will be reversed
  // (date, invoice, amount, source journal number) plus the running totals,
  // so the operator can spot-check before committing.
  const [voidReverseReason, setVoidReverseReason] = useState("");
  const [showVoidReverse, setShowVoidReverse] = useState(false);
  const openVoidReverse = () => {
    setVoidReverseReason("");
    setErrorMsg(null);
    setShowVoidReverse(true);
  };
  const confirmVoidWithReversals = async (id: number) => {
    const reason = voidReverseReason.trim();
    if (reason.length < 5) return;
    setBusy(true); setErrorMsg(null);
    const r = await authFetch(`${API}/api/finance/vendor-payments/${id}/void-with-reversals`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ reason }),
    });
    setBusy(false);
    if (!r.ok) {
      try { const j = await r.json(); setErrorMsg(`${j.error || "Void & reverse failed"}${j.details ? ": " + j.details.join("; ") : ""}`); }
      catch { setErrorMsg("Void & reverse failed"); }
      return;
    }
    setShowVoidReverse(false);
    reload(); reloadDetail();
  };

  const createAdvance = async () => {
    setBusy(true); setErrorMsg(null);
    const gross = parseFloat(advForm.gross_amount);
    const tds = parseFloat(advForm.tds_amount || "0");
    if (!advForm.supplier_id) { setErrorMsg("Pick a supplier"); setBusy(false); return; }
    if (!advForm.bank_account_id) { setErrorMsg("Pick a bank/cash account"); setBusy(false); return; }
    if (!Number.isFinite(gross) || gross <= 0) { setErrorMsg("Enter a positive gross amount"); setBusy(false); return; }
    if (!Number.isFinite(tds) || tds < 0 || tds > gross) { setErrorMsg("TDS must be between 0 and the gross amount"); setBusy(false); return; }
    const r = await authFetch(`${API}/api/finance/vendor-payments`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({
        supplier_id: parseInt(advForm.supplier_id),
        payment_date: advForm.payment_date,
        payment_mode: advForm.payment_mode,
        bank_account_id: parseInt(advForm.bank_account_id),
        gross_amount: gross,
        tds_amount: tds,
        utr_number: advForm.utr_number || null,
        cheque_number: advForm.cheque_number || null,
        cheque_date: advForm.cheque_date || null,
        notes: advForm.notes || null,
        is_advance: true,
      }),
    });
    setBusy(false);
    if (!r.ok) {
      try { const j = await r.json(); setErrorMsg(j.error || "Failed to create advance"); }
      catch { setErrorMsg("Failed to create advance"); }
      return;
    }
    setShowAdvForm(false);
    setAdvForm({ supplier_id: "", payment_date: todayIso, payment_mode: "neft", bank_account_id: "", gross_amount: "", tds_amount: "0", utr_number: "", cheque_number: "", cheque_date: "", notes: "" });
    reload();
  };

  // Task #158: settle an approved advance against one or more invoices.
  const [settleRows, setSettleRows] = useState<{ invoice_id: string; amount: string }[]>([{ invoice_id: "", amount: "" }]);
  const settleAdvance = async (id: number) => {
    setBusy(true); setErrorMsg(null);
    const allocations = settleRows
      .map(r => ({ invoice_id: parseInt(r.invoice_id), amount: parseFloat(r.amount) }))
      .filter(r => Number.isFinite(r.invoice_id) && r.invoice_id > 0 && Number.isFinite(r.amount) && r.amount > 0);
    if (allocations.length === 0) { setErrorMsg("Add at least one invoice with a positive amount"); setBusy(false); return; }
    const r = await authFetch(`${API}/api/finance/vendor-payments/${id}/settle`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ allocations }),
    });
    setBusy(false);
    if (!r.ok) {
      try { const j = await r.json(); setErrorMsg(`${j.error || "Settlement failed"}${j.details ? ": " + j.details.join("; ") : ""}`); }
      catch { setErrorMsg("Settlement failed"); }
      return;
    }
    setSettleRows([{ invoice_id: "", amount: "" }]);
    reload(); reloadDetail();
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h2 className="font-semibold">Vendor Payments</h2>
        <button
          onClick={() => setShowAdvForm(v => !v)}
          className="px-3 py-1.5 text-sm bg-primary text-white rounded">
          {showAdvForm ? "Cancel" : "+ Record Advance Payment"}
        </button>
      </div>
      {errorMsg && <div className="bg-red-50 border border-red-200 text-red-700 text-sm rounded p-2">{errorMsg}</div>}

      {showAdvForm && (
        <div className="bg-white border rounded-lg p-4 space-y-3">
          <div className="flex items-center gap-2 text-sm">
            <span className="px-2 py-0.5 text-xs rounded bg-indigo-100 text-indigo-700 font-semibold">ADVANCE</span>
            <span className="text-gray-500">Pays a supplier before any invoice arrives. Posts Dr Advance to Suppliers / Cr Bank (+ optional TDS) on approval; match against an invoice later to settle.</span>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs text-gray-500 mb-1" id="adv-supplier-label">Supplier *</label>
              <SearchableCombobox
                options={(suppliers || []).map((s: any) => ({ value: String(s.id), label: s.supplier_name, hint: s.supplier_code }))}
                value={advForm.supplier_id}
                onChange={(v) => setAdvForm({ ...advForm, supplier_id: v })}
                placeholder="— Select supplier —"
                searchPlaceholder="Search suppliers…"
                emptyText="No suppliers match."
                ariaLabelledBy="adv-supplier-label"
                className="w-full"
                triggerClassName="w-full min-w-0"
              />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">Payment Date *</label>
              <input type="date" value={advForm.payment_date} onChange={e => setAdvForm({ ...advForm, payment_date: e.target.value })} className="w-full border rounded px-3 py-1.5 text-sm" />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">Mode</label>
              <select value={advForm.payment_mode} onChange={e => setAdvForm({ ...advForm, payment_mode: e.target.value })} className="w-full border rounded px-3 py-1.5 text-sm">
                <option value="neft">NEFT</option><option value="rtgs">RTGS</option><option value="imps">IMPS</option><option value="upi">UPI</option><option value="cheque">Cheque</option><option value="cash">Cash</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1" id="adv-bank-account-label">Bank/Cash Account *</label>
              <SearchableCombobox
                options={bankCashAccounts.map((a: any) => ({ value: String(a.id), label: `${a.account_code} — ${a.account_name}` }))}
                value={advForm.bank_account_id}
                onChange={(v) => setAdvForm({ ...advForm, bank_account_id: v })}
                placeholder="— Select account —"
                searchPlaceholder="Search accounts…"
                emptyText="No accounts match."
                ariaLabelledBy="adv-bank-account-label"
                className="w-full"
                triggerClassName="w-full min-w-0"
              />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">Gross Amount *</label>
              <input type="number" step="0.01" min="0" value={advForm.gross_amount} onChange={e => setAdvForm({ ...advForm, gross_amount: e.target.value })} className="w-full border rounded px-3 py-1.5 text-sm" />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">TDS Amount</label>
              <input type="number" step="0.01" min="0" value={advForm.tds_amount} onChange={e => setAdvForm({ ...advForm, tds_amount: e.target.value })} className="w-full border rounded px-3 py-1.5 text-sm" />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">UTR / Reference</label>
              <input value={advForm.utr_number} onChange={e => setAdvForm({ ...advForm, utr_number: e.target.value })} className="w-full border rounded px-3 py-1.5 text-sm" />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">Cheque #</label>
              <input value={advForm.cheque_number} onChange={e => setAdvForm({ ...advForm, cheque_number: e.target.value })} className="w-full border rounded px-3 py-1.5 text-sm" />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">Cheque Date</label>
              <input type="date" value={advForm.cheque_date} onChange={e => setAdvForm({ ...advForm, cheque_date: e.target.value })} className="w-full border rounded px-3 py-1.5 text-sm" />
            </div>
            <div className="col-span-3">
              <label className="block text-xs text-gray-500 mb-1">Notes</label>
              <input value={advForm.notes} onChange={e => setAdvForm({ ...advForm, notes: e.target.value })} className="w-full border rounded px-3 py-1.5 text-sm" placeholder="e.g. PO/2026-27/000123 advance against medicine order" />
            </div>
          </div>
          <div className="text-xs text-gray-500">
            Net cash out: <span className="font-medium text-gray-700">{formatINR(Math.max(0, (parseFloat(advForm.gross_amount) || 0) - (parseFloat(advForm.tds_amount) || 0)))}</span>
          </div>
          <button disabled={busy} onClick={createAdvance} className="px-4 py-1.5 text-sm bg-primary text-white rounded disabled:opacity-40">Save Advance (draft)</button>
        </div>
      )}
      {viewId && detail && (
        <div className="bg-white border rounded-lg p-4 space-y-3">
          <div className="flex justify-between">
            <div>
              <p className="font-semibold font-mono">
                {detail.payment_number}
                {detail.is_advance && <span className="ml-2 px-2 py-0.5 text-xs rounded bg-indigo-100 text-indigo-700">ADVANCE</span>}
              </p>
              <p className="text-sm text-gray-500">{detail.supplier_name} | {formatDate(detail.payment_date)} | {detail.payment_mode?.toUpperCase()} | <span className={`capitalize ${detail.status === 'approved' ? 'text-green-700' : detail.status === 'voided' ? 'text-red-700' : 'text-amber-600'}`}>{detail.status}</span></p>
            </div>
            <button onClick={() => setViewId(null)} className="text-sm text-gray-400 hover:text-gray-600">Close</button>
          </div>
          <div className="grid md:grid-cols-3 gap-3 text-sm">
            <div><p className="text-xs text-gray-500">Gross</p><p className="font-medium">{formatINR(detail.gross_amount)}</p></div>
            <div><p className="text-xs text-gray-500">TDS</p><p className="font-medium">{formatINR(detail.tds_amount)}</p></div>
            <div><p className="text-xs text-gray-500">Net Paid</p><p className="font-medium">{formatINR(detail.net_amount)}</p></div>
            <div><p className="text-xs text-gray-500">Bank/Cash</p><p className="font-medium">{detail.bank_account_code ? `${detail.bank_account_code} - ${detail.bank_account_name}` : "—"}</p></div>
            <div><p className="text-xs text-gray-500">UTR</p><p className="font-medium">{detail.utr_number || "—"}</p></div>
            <div><p className="text-xs text-gray-500">Approved</p><p className="font-medium">{detail.approved_at ? formatDateTime(detail.approved_at) : "—"}</p></div>
            {detail.is_advance && (
              <div className="md:col-span-3 bg-indigo-50 border border-indigo-200 rounded p-2 text-xs text-indigo-900">
                Advance balance remaining: <span className="font-semibold">{formatINR(detail.advance_outstanding ?? detail.gross_amount)}</span>
                {" "}of {formatINR(detail.gross_amount)} (settled {formatINR(Number(detail.gross_amount || 0) - Number(detail.advance_outstanding ?? detail.gross_amount ?? 0))})
              </div>
            )}
          </div>

          {!detail.is_advance && (
            <div>
              <h4 className="text-sm font-semibold mb-1">Invoice Allocations</h4>
              <table className="w-full text-sm">
                <thead><tr className="text-xs text-gray-500 border-b"><th className="py-1 text-left">Invoice</th><th className="py-1 text-right">Allocated</th><th className="py-1 text-right">Outstanding</th><th className="py-1 text-right">Paid</th><th className="py-1 text-left">Status</th></tr></thead>
                <tbody>
                  {(detail.allocations || []).map((a: any, i: number) => (
                    <tr key={i} className="border-b">
                      <td className="py-1 font-mono text-xs">{a.invoice?.invoice_number || a.invoice?.system_reference || `#${a.invoice_id}`}</td>
                      <td className="py-1 text-right">{formatINR(a.amount)}</td>
                      <td className="py-1 text-right">{a.invoice ? formatINR(a.invoice.amount_outstanding) : "—"}</td>
                      <td className="py-1 text-right">{a.invoice ? formatINR(a.invoice.amount_paid) : "—"}</td>
                      <td className="py-1 capitalize">{a.invoice?.status || "—"}</td>
                    </tr>
                  ))}
                  {(!detail.allocations || detail.allocations.length === 0) && <tr><td colSpan={5} className="py-2 text-center text-gray-400 text-xs">No allocations</td></tr>}
                </tbody>
              </table>
            </div>
          )}

          {detail.is_advance && (
            <div>
              <h4 className="text-sm font-semibold mb-1">Advance Settlement History</h4>
              <table className="w-full text-sm">
                <thead><tr className="text-xs text-gray-500 border-b"><th className="py-1 text-left">When</th><th className="py-1 text-left">Invoice</th><th className="py-1 text-right">Amount</th><th className="py-1 text-left">Journal</th></tr></thead>
                <tbody>
                  {(detail.advance_settlements_detail || []).map((s: any, i: number) => (
                    <tr key={i} className="border-b">
                      <td className="py-1 text-xs">{s.settled_at ? formatDateTime(s.settled_at) : "—"}</td>
                      <td className="py-1 font-mono text-xs">{s.invoice?.invoice_number || s.invoice?.system_reference || `#${s.invoice_id}`}</td>
                      <td className="py-1 text-right">{formatINR(s.amount)}</td>
                      <td className="py-1 text-xs text-gray-500">{s.journal_entry_id ? `JE #${s.journal_entry_id}` : "—"}</td>
                    </tr>
                  ))}
                  {(!detail.advance_settlements_detail || detail.advance_settlements_detail.length === 0) && (
                    <tr><td colSpan={4} className="py-2 text-center text-gray-400 text-xs">No settlements yet — match this advance against an invoice below.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          )}

          {detail.is_advance && detail.status === "approved" && Number(detail.advance_outstanding ?? 0) > 0.01 && (
            <div className="border border-indigo-200 bg-indigo-50/40 rounded-lg p-3 space-y-2">
              <h4 className="text-sm font-semibold text-indigo-900">Settle Advance Against Invoice(s)</h4>
              <p className="text-xs text-indigo-800">
                Posts Dr Accounts Payable / Cr Advance to Suppliers for the chosen amount(s) and reduces the matched invoice's outstanding balance.
              </p>
              {settleRows.map((row, idx) => (
                <div key={idx} className="grid grid-cols-12 gap-2 items-end">
                  <div className="col-span-7">
                    <label className="block text-xs text-gray-500 mb-1">Invoice (same supplier, approved)</label>
                    <select
                      value={row.invoice_id}
                      onChange={e => {
                        const next = [...settleRows];
                        next[idx] = { ...next[idx], invoice_id: e.target.value };
                        setSettleRows(next);
                      }}
                      className="w-full border rounded px-2 py-1.5 text-sm">
                      <option value="">— Select invoice —</option>
                      {(openInvoices || []).filter((inv: any) => Number(inv.amount_outstanding) > 0.01).map((inv: any) => (
                        <option key={inv.id} value={inv.id}>
                          {inv.invoice_number || inv.system_reference} — outstanding {formatINR(inv.amount_outstanding)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="col-span-3">
                    <label className="block text-xs text-gray-500 mb-1">Amount</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={row.amount}
                      onChange={e => {
                        const next = [...settleRows];
                        next[idx] = { ...next[idx], amount: e.target.value };
                        setSettleRows(next);
                      }}
                      className="w-full border rounded px-2 py-1.5 text-sm" />
                  </div>
                  <div className="col-span-2">
                    {settleRows.length > 1 && (
                      <button
                        onClick={() => setSettleRows(settleRows.filter((_, i) => i !== idx))}
                        className="text-xs text-red-600 underline">Remove</button>
                    )}
                  </div>
                </div>
              ))}
              <div className="flex gap-2 items-center">
                <button
                  onClick={() => setSettleRows([...settleRows, { invoice_id: "", amount: "" }])}
                  className="text-xs text-indigo-700 underline">+ Another invoice</button>
                <span className="text-xs text-gray-500">
                  Allocating: <span className="font-medium">{formatINR(settleRows.reduce((s, r) => s + (parseFloat(r.amount) || 0), 0))}</span>
                  {" / available "}<span className="font-medium">{formatINR(detail.advance_outstanding ?? 0)}</span>
                </span>
                <button
                  disabled={busy}
                  onClick={() => settleAdvance(detail.id)}
                  className="ml-auto px-3 py-1.5 text-sm bg-indigo-600 text-white rounded disabled:opacity-40">
                  Settle Advance
                </button>
              </div>
            </div>
          )}

          {detail.journal_entry ? (
            <div>
              <h4 className="text-sm font-semibold mb-1">Linked Journal Entry — <span className="font-mono">{detail.journal_entry.entry_number}</span> <span className={`ml-2 px-2 py-0.5 text-xs rounded ${detail.journal_entry.status === 'posted' ? 'bg-green-100 text-green-700' : detail.journal_entry.status === 'reversed' ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-700'}`}>{detail.journal_entry.status}</span></h4>
              <table className="w-full text-sm">
                <thead><tr className="text-xs text-gray-500 border-b"><th className="py-1 text-left">Account</th><th className="py-1 text-right">Debit</th><th className="py-1 text-right">Credit</th></tr></thead>
                <tbody>
                  {detail.journal_entry.lines?.map((l: any) => (
                    <tr key={l.id} className="border-b">
                      <td className="py-1">{l.account_code} - {l.account_name}</td>
                      <td className="py-1 text-right">{parseFloat(l.debit_amount) > 0 ? formatINR(l.debit_amount) : ""}</td>
                      <td className="py-1 text-right">{parseFloat(l.credit_amount) > 0 ? formatINR(l.credit_amount) : ""}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot><tr className="font-semibold"><td className="py-1">Total</td><td className="py-1 text-right">{formatINR(detail.journal_entry.total_debit)}</td><td className="py-1 text-right">{formatINR(detail.journal_entry.total_credit)}</td></tr></tfoot>
              </table>
            </div>
          ) : (
            <p className="text-sm text-gray-400 italic">No journal entry yet — approve to post the cash/bank journal.</p>
          )}

          {/* Task #845: when a payment was voided (especially an advance voided
              with "Void & reverse all settlements"), show the full chain of
              reversal journals that were posted — each settlement reversal plus
              the original advance reversal — so the operator can see which
              entries hit which invoices and drill into any of them. */}
          {detail.status === "voided" && (detail.reversal_journals || []).length > 0 && (
            <div data-testid="reversal-journals-section">
              <h4 className="text-sm font-semibold mb-1">
                Reversal Journals
                <span className="ml-2 text-xs font-normal text-gray-500">
                  posted when this payment was voided
                </span>
              </h4>
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-xs text-gray-500 border-b">
                    <th className="py-1 text-left">Entry</th>
                    <th className="py-1 text-left">Date</th>
                    <th className="py-1 text-left">Reverses</th>
                    <th className="py-1 text-left">Target Invoice</th>
                    <th className="py-1 text-right">Amount</th>
                    <th className="py-1"></th>
                  </tr>
                </thead>
                <tbody>
                  {(detail.reversal_journals || []).map((r: any) => (
                    <tr key={r.id} className="border-b align-top" data-testid={`reversal-journal-${r.id}`}>
                      <td className="py-1 font-mono text-xs">
                        {r.entry_number}
                        {r.is_advance_reversal && (
                          <span className="ml-1 px-1.5 py-0.5 text-[10px] rounded bg-indigo-100 text-indigo-700 font-semibold">
                            {detail.is_advance ? "ADVANCE" : "ORIGINAL"}
                          </span>
                        )}
                      </td>
                      <td className="py-1 text-xs">{r.entry_date ? formatDate(r.entry_date) : "—"}</td>
                      <td className="py-1 font-mono text-xs text-gray-500">{r.reversed_entry_number || "—"}</td>
                      <td className="py-1 text-xs">
                        {r.is_advance_reversal ? (
                          <span className="text-gray-400">— ({detail.is_advance ? "advance" : "payment"})</span>
                        ) : (r.target_invoices || []).length > 0 ? (
                          <div className="space-y-0.5">
                            {(r.target_invoices || []).map((t: any, ti: number) => (
                              <div key={ti} className="font-mono">
                                {t.invoice?.invoice_number || t.invoice?.system_reference || `#${t.invoice_id}`}
                                <span className="text-gray-500"> ({formatINR(t.amount)})</span>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <span className="text-gray-400">—</span>
                        )}
                      </td>
                      <td className="py-1 text-right">{formatINR(r.amount)}</td>
                      <td className="py-1 text-right">
                        <button
                          onClick={() => openJournal(r.id)}
                          className="text-xs text-blue-600 hover:underline"
                          data-testid={`view-reversal-journal-${r.id}`}
                        >
                          View →
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="flex gap-2 flex-wrap">
            {detail.status === 'draft' && <button disabled={busy} onClick={() => approve(detail.id)} className="px-3 py-1.5 text-sm bg-green-600 text-white rounded disabled:opacity-40">Approve & Post Journal</button>}
            {/* Task #780: hide the plain void button for advances that already
                have settlements — it would always error. Steer the operator
                toward the explicit "Void & reverse all settlements" option. */}
            {detail.status === 'approved' && !(detail.is_advance && (detail.advance_settlements_detail || []).length > 0) && (
              <button disabled={busy} onClick={() => voidPayment(detail.id)} className="px-3 py-1.5 text-sm bg-red-600 text-white rounded disabled:opacity-40">Void Payment (reverse JE)</button>
            )}
            {detail.status === 'approved' && detail.is_advance && (detail.advance_settlements_detail || []).length > 0 && (
              <button
                disabled={busy}
                onClick={openVoidReverse}
                className="px-3 py-1.5 text-sm bg-red-700 text-white rounded disabled:opacity-40"
                title="Preview every settlement that will be reversed before confirming the void."
                data-testid="button-void-reverse"
              >
                Void &amp; reverse all settlements
              </button>
            )}
          </div>
        </div>
      )}

      {showVoidReverse && detail && (
        <VoidReversePreviewDialog
          detail={detail}
          reason={voidReverseReason}
          onReasonChange={setVoidReverseReason}
          busy={busy}
          onCancel={() => setShowVoidReverse(false)}
          onConfirm={() => confirmVoidWithReversals(detail.id)}
        />
      )}
      <div className="bg-white border rounded-lg overflow-auto">
        <table className="w-full text-sm text-left">
          <thead className="bg-gray-50"><tr className="text-xs text-gray-500 uppercase"><th className="px-3 py-2">Payment No.</th><th className="px-3 py-2">Supplier</th><th className="px-3 py-2">Date</th><th className="px-3 py-2">Mode</th><th className="px-3 py-2 text-right">Gross</th><th className="px-3 py-2 text-right">TDS</th><th className="px-3 py-2 text-right">Net</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">JE</th></tr></thead>
          <tbody>
            {payments?.map((p: any) => (
              <tr key={p.id} className="border-b hover:bg-gray-50 cursor-pointer" onClick={() => setViewId(p.id)}>
                <td className="px-3 py-2 font-mono text-xs">
                  {p.payment_number}
                  {p.is_advance && <span className="ml-2 px-1.5 py-0.5 text-[10px] rounded bg-indigo-100 text-indigo-700 font-semibold">ADV</span>}
                </td>
                <td className="px-3 py-2">{p.supplier_name}</td>
                <td className="px-3 py-2">{formatDate(p.payment_date)}</td>
                <td className="px-3 py-2 uppercase">{p.payment_mode}</td>
                <td className="px-3 py-2 text-right">{formatINR(p.gross_amount)}</td>
                <td className="px-3 py-2 text-right">{formatINR(p.tds_amount)}</td>
                <td className="px-3 py-2 text-right">{formatINR(p.net_amount)}</td>
                <td className="px-3 py-2"><span className={`px-2 py-0.5 text-xs rounded capitalize ${p.status === 'approved' ? 'bg-green-100 text-green-700' : p.status === 'voided' ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-700'}`}>{p.status}</span></td>
                <td className="px-3 py-2 text-xs text-gray-500">{p.journal_entry_id ? `#${p.journal_entry_id}` : "—"}</td>
              </tr>
            ))}
            {(!payments || payments.length === 0) && <tr><td colSpan={9} className="px-3 py-6 text-center text-gray-400">No vendor payments</td></tr>}
          </tbody>
        </table>
      </div>

      {/* Task #845: drill-in modal for a reversal (or any) journal entry. */}
      {jeViewId !== null && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-4 overflow-auto"
          onClick={closeJournal}
          data-testid="vendor-journal-drilldown-overlay"
        >
          <div
            className="bg-white rounded-lg shadow-xl w-full max-w-2xl mt-16 p-5 space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex justify-between items-start">
              <h3 className="text-sm font-semibold">
                Journal Entry
                {jeDetail?.entry_number && (
                  <>
                    {" — "}
                    <span className="font-mono">{jeDetail.entry_number}</span>
                  </>
                )}
                {jeDetail?.status && (
                  <span
                    className={`ml-2 px-2 py-0.5 text-xs rounded ${
                      jeDetail.status === "posted"
                        ? "bg-green-100 text-green-700"
                        : jeDetail.status === "reversed"
                          ? "bg-red-100 text-red-700"
                          : "bg-amber-100 text-amber-700"
                    }`}
                  >
                    {jeDetail.status}
                  </span>
                )}
              </h3>
              <button onClick={closeJournal} className="text-xs text-gray-500 hover:text-gray-700">Close</button>
            </div>

            {jeLoading && <p className="text-sm text-gray-400">Loading journal entry…</p>}
            {jeError && <p className="text-sm text-red-600">{jeError}</p>}

            {jeDetail && (
              <>
                <div className="text-xs text-gray-500 space-y-0.5">
                  <p>Date: {formatDate(jeDetail.entry_date)}</p>
                  {jeDetail.narration && <p>Narration: {jeDetail.narration}</p>}
                </div>
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-xs text-gray-500 border-b">
                      <th className="py-1 text-left">Account</th>
                      <th className="py-1 text-right">Debit</th>
                      <th className="py-1 text-right">Credit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {jeDetail.lines?.map((l: any) => (
                      <tr key={l.id} className="border-b">
                        <td className="py-1">{l.account_code} - {l.account_name}</td>
                        <td className="py-1 text-right">{parseFloat(l.debit_amount) > 0 ? formatINR(l.debit_amount) : ""}</td>
                        <td className="py-1 text-right">{parseFloat(l.credit_amount) > 0 ? formatINR(l.credit_amount) : ""}</td>
                      </tr>
                    ))}
                    {(!jeDetail.lines || jeDetail.lines.length === 0) && (
                      <tr><td colSpan={3} className="py-3 text-center text-gray-400">No lines recorded</td></tr>
                    )}
                  </tbody>
                  <tfoot>
                    <tr className="font-semibold">
                      <td className="py-1">Total</td>
                      <td className="py-1 text-right">{formatINR(jeDetail.total_debit)}</td>
                      <td className="py-1 text-right">{formatINR(jeDetail.total_credit)}</td>
                    </tr>
                  </tfoot>
                </table>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function PayrollTab() {
  const { data: runs, reload } = useFetch<any[]>("/api/finance/payroll/summary");
  const { accessToken } = useAuth();
  const [showForm, setShowForm] = useState(false);
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));

  const initRun = async () => {
    const r = await authFetch(`${API}/api/finance/payroll/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ payroll_month: month }),
    });
    if (r.ok) { setShowForm(false); reload(); }
  };

  const calcRun = async (id: number) => {
    await authFetch(`${API}/api/finance/payroll/run/${id}/calculate`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    reload();
  };

  const approveRun = async (id: number) => {
    await authFetch(`${API}/api/finance/payroll/run/${id}/approve`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    reload();
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h2 className="font-semibold">Payroll Management</h2>
        <button onClick={() => setShowForm(!showForm)} className="px-3 py-1.5 text-sm bg-primary text-white rounded">{showForm ? "Cancel" : "+ New Payroll Run"}</button>
      </div>
      {showForm && (
        <div className="bg-white border rounded-lg p-4 flex gap-3 items-end">
          <div><label className="text-xs text-gray-500">Month</label><input type="month" value={month} onChange={e => setMonth(e.target.value)} className="w-full border rounded px-3 py-1.5 text-sm" /></div>
          <button onClick={initRun} className="px-4 py-1.5 text-sm bg-primary text-white rounded">Create Run</button>
        </div>
      )}
      <div className="bg-white border rounded-lg overflow-auto">
        <table className="w-full text-sm text-left">
          <thead className="bg-gray-50"><tr className="text-xs text-gray-500 uppercase"><th className="px-3 py-2">Month</th><th className="px-3 py-2">Employees</th><th className="px-3 py-2 text-right">Gross</th><th className="px-3 py-2 text-right">Deductions</th><th className="px-3 py-2 text-right">Net Salary</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Actions</th></tr></thead>
          <tbody>
            {runs?.map((r: any) => (
              <tr key={r.id} className="border-b">
                <td className="px-3 py-2">{r.payroll_month}</td><td className="px-3 py-2">{r.employee_count}</td><td className="px-3 py-2 text-right">{formatINR(r.total_gross_salary)}</td><td className="px-3 py-2 text-right">{formatINR(r.total_deductions)}</td><td className="px-3 py-2 text-right font-medium">{formatINR(r.total_net_salary)}</td>
                <td className="px-3 py-2"><span className={`px-2 py-0.5 text-xs rounded ${r.status === 'processed' ? 'bg-green-100 text-green-700' : r.status === 'approved' ? 'bg-blue-100 text-blue-700' : r.status === 'calculated' ? 'bg-amber-100 text-amber-700' : 'bg-gray-100'}`}>{r.status}</span></td>
                <td className="px-3 py-2 flex gap-1">
                  {r.status === "draft" && <button onClick={() => calcRun(r.id)} className="text-xs text-primary underline">Calculate</button>}
                  {r.status === "calculated" && <button onClick={() => approveRun(r.id)} className="text-xs text-green-600 underline">Approve</button>}
                </td>
              </tr>
            ))}
            {(!runs || runs.length === 0) && <tr><td colSpan={7} className="px-3 py-6 text-center text-gray-400">No payroll runs</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function GstTab() {
  const { data: gstr3b } = useFetch<any>("/api/finance/gst/gstr3b");
  const { data: itc } = useFetch<any[]>("/api/finance/gst/itc-summary");

  return (
    <div className="space-y-4">
      <h2 className="font-semibold">GST Management</h2>
      <div className="grid md:grid-cols-2 gap-6">
        <div className="bg-white border rounded-lg p-4">
          <h3 className="font-semibold text-sm mb-3">GSTR-3B Summary</h3>
          {gstr3b ? (
            <div className="space-y-3">
              <div><p className="text-xs text-gray-500">Output Tax (Sales)</p>
                <div className="flex justify-between text-sm"><span>CGST</span><span>{formatINR(gstr3b.output_tax.cgst)}</span></div>
                <div className="flex justify-between text-sm"><span>SGST</span><span>{formatINR(gstr3b.output_tax.sgst)}</span></div>
                <div className="flex justify-between text-sm"><span>IGST</span><span>{formatINR(gstr3b.output_tax.igst)}</span></div>
              </div>
              <div><p className="text-xs text-gray-500">Input Tax Credit</p>
                <div className="flex justify-between text-sm"><span>CGST</span><span>{formatINR(gstr3b.input_tax.cgst)}</span></div>
                <div className="flex justify-between text-sm"><span>SGST</span><span>{formatINR(gstr3b.input_tax.sgst)}</span></div>
                <div className="flex justify-between text-sm"><span>IGST</span><span>{formatINR(gstr3b.input_tax.igst)}</span></div>
              </div>
              <div className="border-t pt-2"><p className="text-xs text-gray-500 font-semibold">Net Payable</p>
                <div className="flex justify-between text-sm font-bold"><span>CGST</span><span>{formatINR(gstr3b.net_payable.cgst)}</span></div>
                <div className="flex justify-between text-sm font-bold"><span>SGST</span><span>{formatINR(gstr3b.net_payable.sgst)}</span></div>
                <div className="flex justify-between text-sm font-bold"><span>IGST</span><span>{formatINR(gstr3b.net_payable.igst)}</span></div>
              </div>
            </div>
          ) : <p className="text-sm text-gray-400">No GST data</p>}
        </div>
        <div className="bg-white border rounded-lg p-4">
          <h3 className="font-semibold text-sm mb-3">ITC Summary</h3>
          {itc && itc.length > 0 ? (
            <div className="space-y-2">
              {itc.map((r: any, i: number) => (
                <div key={i} className="flex justify-between text-sm"><span>{r.itc_eligible ? (r.itc_claimed ? "ITC Claimed" : "ITC Eligible") : "Not Eligible"}</span><span>{formatINR(r.total_tax)} ({r.count} txns)</span></div>
              ))}
            </div>
          ) : <p className="text-sm text-gray-400">No ITC data</p>}
        </div>
      </div>
    </div>
  );
}

function TdsTab() {
  const { data: liability } = useFetch<any[]>("/api/finance/tds/liability?financial_year=2026-2027");
  return (
    <div className="space-y-4">
      <h2 className="font-semibold">TDS Management</h2>
      <div className="bg-white border rounded-lg overflow-auto">
        <table className="w-full text-sm text-left">
          <thead className="bg-gray-50"><tr className="text-xs text-gray-500 uppercase"><th className="px-3 py-2">Section</th><th className="px-3 py-2">Quarter</th><th className="px-3 py-2 text-right">Deductions</th><th className="px-3 py-2 text-right">Total TDS</th><th className="px-3 py-2 text-right">Paid</th><th className="px-3 py-2 text-right">Pending</th></tr></thead>
          <tbody>
            {liability?.map((r: any, i: number) => {
              const pending = parseFloat(r.total_tds) - parseFloat(r.paid_amount || 0);
              return (
                <tr key={i} className="border-b"><td className="px-3 py-2">{r.tds_section}</td><td className="px-3 py-2">{r.quarter}</td><td className="px-3 py-2 text-right">{r.deduction_count}</td><td className="px-3 py-2 text-right">{formatINR(r.total_tds)}</td><td className="px-3 py-2 text-right">{formatINR(r.paid_amount)}</td><td className="px-3 py-2 text-right font-medium">{formatINR(pending)}</td></tr>
              );
            })}
            {(!liability || liability.length === 0) && <tr><td colSpan={6} className="px-3 py-6 text-center text-gray-400">No TDS transactions</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function AssetsTab() {
  const { data: assets, reload } = useFetch<any[]>("/api/finance/assets");
  const { accessToken } = useAuth();

  const runDep = async () => {
    const r = await authFetch(`${API}/api/finance/assets/depreciation/run`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (r.ok) { const d = await r.json(); alert(`Depreciation processed for ${d.assets_processed} assets. Total: Rs. ${Math.round(d.total_depreciation).toLocaleString("en-IN")}`); reload(); }
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h2 className="font-semibold">Fixed Assets Register</h2>
        <button onClick={runDep} className="px-3 py-1.5 text-sm bg-amber-600 text-white rounded">Run Depreciation</button>
      </div>
      <div className="bg-white border rounded-lg overflow-auto">
        <table className="w-full text-sm text-left">
          <thead className="bg-gray-50"><tr className="text-xs text-gray-500 uppercase"><th className="px-3 py-2">Asset No.</th><th className="px-3 py-2">Name</th><th className="px-3 py-2">Category</th><th className="px-3 py-2">Dept</th><th className="px-3 py-2 text-right">Cost</th><th className="px-3 py-2 text-right">Acc. Dep.</th><th className="px-3 py-2 text-right">NBV</th><th className="px-3 py-2">Method</th><th className="px-3 py-2">Status</th></tr></thead>
          <tbody>
            {assets?.map((a: any) => (
              <tr key={a.id} className="border-b"><td className="px-3 py-2 font-mono text-xs">{a.asset_number}</td><td className="px-3 py-2">{a.asset_name}</td><td className="px-3 py-2 capitalize">{a.asset_category?.replace(/_/g, " ")}</td><td className="px-3 py-2">{a.department_name || "-"}</td><td className="px-3 py-2 text-right">{formatINR(a.purchase_cost)}</td><td className="px-3 py-2 text-right">{formatINR(a.accumulated_depreciation)}</td><td className="px-3 py-2 text-right font-medium">{formatINR(a.net_book_value)}</td><td className="px-3 py-2 uppercase">{a.depreciation_method}</td><td className="px-3 py-2 capitalize">{a.status}</td></tr>
            ))}
            {(!assets || assets.length === 0) && <tr><td colSpan={9} className="px-3 py-6 text-center text-gray-400">No fixed assets registered</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function BudgetTab() {
  const { data: budgets } = useFetch<any[]>("/api/finance/budget?financial_year=2026-2027");
  return (
    <div className="space-y-4">
      <h2 className="font-semibold">Budget (FY 2026-2027)</h2>
      <div className="bg-white border rounded-lg overflow-auto">
        <table className="w-full text-sm text-left">
          <thead className="bg-gray-50"><tr className="text-xs text-gray-500 uppercase"><th className="px-3 py-2">Account</th><th className="px-3 py-2">Department</th><th className="px-3 py-2">Type</th><th className="px-3 py-2 text-right">Annual</th><th className="px-3 py-2 text-right">Q1</th><th className="px-3 py-2 text-right">Q2</th><th className="px-3 py-2 text-right">Q3</th><th className="px-3 py-2 text-right">Q4</th><th className="px-3 py-2">Status</th></tr></thead>
          <tbody>
            {budgets?.map((b: any) => (
              <tr key={b.id} className="border-b"><td className="px-3 py-2">{b.account_name || b.account_code}</td><td className="px-3 py-2">{b.department_name || "All"}</td><td className="px-3 py-2 capitalize">{b.budget_type}</td><td className="px-3 py-2 text-right font-medium">{formatINR(b.annual_budget)}</td><td className="px-3 py-2 text-right">{formatINR(b.q1_budget)}</td><td className="px-3 py-2 text-right">{formatINR(b.q2_budget)}</td><td className="px-3 py-2 text-right">{formatINR(b.q3_budget)}</td><td className="px-3 py-2 text-right">{formatINR(b.q4_budget)}</td><td className="px-3 py-2 capitalize">{b.status}</td></tr>
            ))}
            {(!budgets || budgets.length === 0) && <tr><td colSpan={9} className="px-3 py-6 text-center text-gray-400">No budgets created for this FY</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function BankReconTab() {
  const { data: history } = useFetch<any[]>("/api/finance/bank-recon/history");
  const { data: accounts } = useFetch<any[]>("/api/finance/accounts");
  const { accessToken, user } = useAuth();
  const [bankId, setBankId] = useState<number | "">("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  // Task #851: row pending an unmatch confirmation. Clicking "Unmatch" stages
  // the row here so a dialog can show the statement date / amount / payment
  // number before the irreversible undo. `null` means no dialog is open.
  const [unmatchTarget, setUnmatchTarget] = useState<any | null>(null);
  // Task #773: feedback after a CSV upload — `null` until the user
  // imports a statement, then carries the auto-match summary so the
  // upload box can show "X imported, Y auto-matched, Z need review".
  const [uploadResult, setUploadResult] = useState<{
    inserted: number;
    auto_matched: number;
    needs_review: number;
    auto_match_enabled: boolean;
  } | null>(null);
  const [uploadBusy, setUploadBusy] = useState(false);
  // Task #849: spot-check window for the "Recently auto-matched" panel, in days.
  const [autoMatchedDays, setAutoMatchedDays] = useState<number>(7);

  const bankAccounts = (accounts || []).filter(
    (a: any) => a.is_bank_account || a.account_subtype === "bank",
  );

  // Default to first bank account once accounts load.
  useEffect(() => {
    if (bankId === "" && bankAccounts.length > 0) {
      setBankId(bankAccounts[0].id);
    }
  }, [bankAccounts, bankId]);

  const url = (path: string) => (bankId ? `/api/finance/bank-recon/${path}?bank_account_id=${bankId}` : "");
  const { data: unmatchedStmts, reload: reloadStmts } = useFetch<any[]>(url("unmatched"), [bankId]);
  const { data: unmatchedPayments, reload: reloadPayments } = useFetch<any[]>(url("unmatched-payments"), [bankId]);
  const { data: suggestions, reload: reloadSuggestions } = useFetch<any[]>(url("suggestions"), [bankId]);
  const { data: matchedRows, reload: reloadMatched } = useFetch<any[]>(url("matched"), [bankId]);
  // Task #849: recently auto-matched statements for spot-checking.
  const autoMatchedUrl = bankId ? `/api/finance/bank-recon/auto-matched?bank_account_id=${bankId}&days=${autoMatchedDays}` : "";
  const { data: autoMatchedRows, reload: reloadAutoMatched } = useFetch<any[]>(autoMatchedUrl, [bankId, autoMatchedDays]);
  // Task #852: "who unmatched what, and when" audit feed for the selected account.
  const { data: unmatchHistory, reload: reloadUnmatchHistory } = useFetch<any[]>(url("unmatch-history"), [bankId]);
  const { data: settings, reload: reloadSettings } = useFetch<{
    defaults?: { enabled: boolean; dateWindowDays: number; amountTolerance: number; requireUtr: boolean };
    org_default: {
      auto_match_enabled: boolean;
      date_window_days: number;
      amount_tolerance: number;
      require_utr: boolean;
      is_explicit: boolean;
      updated_at: string | null;
    };
    account_overrides: Array<{
      bank_account_id: number;
      auto_match_enabled: boolean;
      date_window_days: number;
      amount_tolerance: number;
      require_utr: boolean;
      updated_at: string | null;
    }>;
  }>("/api/finance/bank-recon/settings");

  const accountOverride = useMemo(() => {
    if (!settings || bankId === "") return null;
    return settings.account_overrides.find((o) => o.bank_account_id === bankId) ?? null;
  }, [settings, bankId]);

  const effectiveAutoMatch = accountOverride
    ? accountOverride.auto_match_enabled
    : settings?.org_default.auto_match_enabled ?? true;

  // Task #850: the tolerance values currently in force for the selected bank
  // account — the per-account override when present, otherwise the org
  // default (which itself falls back to strict defaults when unset).
  const effectiveTolerances = useMemo(() => {
    const src = accountOverride ?? settings?.org_default;
    return {
      date_window_days: src?.date_window_days ?? 0,
      amount_tolerance: src?.amount_tolerance ?? 0,
      require_utr: src?.require_utr ?? false,
    };
  }, [accountOverride, settings]);

  // Task #850: editable draft of the tolerance knobs for the selected bank
  // account. Seeded from the effective values and only persisted when the
  // user clicks "Save tolerances", so typing doesn't fire a PUT per keystroke.
  const [tolDraft, setTolDraft] = useState({ date_window_days: 0, amount_tolerance: 0, require_utr: false });
  const [tolSaving, setTolSaving] = useState(false);
  useEffect(() => {
    setTolDraft({
      date_window_days: effectiveTolerances.date_window_days,
      amount_tolerance: effectiveTolerances.amount_tolerance,
      require_utr: effectiveTolerances.require_utr,
    });
  }, [effectiveTolerances.date_window_days, effectiveTolerances.amount_tolerance, effectiveTolerances.require_utr, bankId]);

  const tolDirty =
    tolDraft.date_window_days !== effectiveTolerances.date_window_days ||
    tolDraft.amount_tolerance !== effectiveTolerances.amount_tolerance ||
    tolDraft.require_utr !== effectiveTolerances.require_utr;

  const saveTolerances = async () => {
    if (bankId === "" || typeof bankId !== "number") return;
    setTolSaving(true);
    // Persist as a per-account override, carrying the account's current
    // on/off state so the tolerance save never flips auto-match itself.
    const enabledNow = accountOverride
      ? accountOverride.auto_match_enabled
      : (settings?.org_default.auto_match_enabled ?? true);
    await updateAutoMatch(bankId, enabledNow, {
      date_window_days: tolDraft.date_window_days,
      amount_tolerance: tolDraft.amount_tolerance,
      require_utr: tolDraft.require_utr,
    });
    setTolSaving(false);
  };

  const reloadAll = useCallback(() => {
    reloadStmts();
    reloadPayments();
    reloadSuggestions();
    reloadMatched();
    reloadAutoMatched();
    reloadUnmatchHistory();
  }, [reloadStmts, reloadPayments, reloadSuggestions, reloadMatched, reloadAutoMatched, reloadUnmatchHistory]);

  // Task #773: parse a CSV with columns date, description, cheque,
  // debit, credit (header row case-insensitive) and POST it to the
  // statement-upload endpoint, then surface the auto-match counts so
  // finance staff don't have to scroll the suggestions list to know
  // what got linked automatically.
  const handleStatementUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !bankId) return;
    setErrorMsg(null);
    setUploadResult(null);
    const text = await file.text();
    const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length < 2) {
      setErrorMsg("CSV is empty — expected a header row plus at least one transaction.");
      return;
    }
    const headers = lines[0].split(",").map((h) => h.trim().toLowerCase().replace(/^"|"$/g, ""));
    const headerIdx = (...names: string[]) => {
      for (const n of names) {
        const i = headers.indexOf(n);
        if (i >= 0) return i;
      }
      return -1;
    };
    const iDate = headerIdx("date", "transaction_date", "txn_date");
    const iDesc = headerIdx("description", "narration", "particulars");
    const iChq = headerIdx("cheque", "cheque_number", "chq", "ref");
    const iDr = headerIdx("debit", "debit_amount", "withdrawal");
    const iCr = headerIdx("credit", "credit_amount", "deposit");
    const iBal = headerIdx("balance", "running_balance");
    if (iDate < 0 || (iDr < 0 && iCr < 0)) {
      setErrorMsg("CSV must have a 'date' column and at least one of 'debit'/'credit'.");
      return;
    }
    const transactions = lines.slice(1).map((line) => {
      const cells = line.split(",").map((v) => v.trim().replace(/^"|"$/g, ""));
      const cell = (i: number) => (i >= 0 ? cells[i] ?? "" : "");
      return {
        transaction_date: cell(iDate),
        description: cell(iDesc),
        cheque_number: cell(iChq),
        debit_amount: parseFloat(cell(iDr) || "0") || 0,
        credit_amount: parseFloat(cell(iCr) || "0") || 0,
        balance: parseFloat(cell(iBal) || "0") || 0,
      };
    }).filter((t) => t.transaction_date);
    if (transactions.length === 0) {
      setErrorMsg("No valid transactions found in the CSV.");
      return;
    }

    setUploadBusy(true);
    try {
      const r = await authFetch(`${API}/api/finance/bank-recon/statement`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ bank_account_id: bankId, transactions }),
      });
      if (!r.ok) {
        const e = await r.json().catch(() => ({}));
        setErrorMsg(e.error || `Upload failed (${r.status})`);
      } else {
        const body = await r.json();
        setUploadResult(body);
        reloadAll();
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "Network error during upload");
    }
    setUploadBusy(false);
  };

  // Task #773: PUT a single setting row. `bank_account_id = null`
  // updates the org-wide default; passing a bank id sets a per-account
  // override that beats the default.
  const updateAutoMatch = async (
    bankAccountId: number | null,
    enabled: boolean,
    tolerances?: { date_window_days?: number; amount_tolerance?: number; require_utr?: boolean },
  ) => {
    setErrorMsg(null);
    try {
      const r = await authFetch(`${API}/api/finance/bank-recon/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ bank_account_id: bankAccountId, auto_match_enabled: enabled, ...(tolerances ?? {}) }),
      });
      if (!r.ok) {
        const e = await r.json().catch(() => ({}));
        setErrorMsg(e.error || `Failed to update auto-match setting (${r.status})`);
      } else {
        reloadSettings();
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "Network error updating settings");
    }
  };

  const confirmMatch = async (statementId: number, journalEntryId: number, method: string) => {
    setErrorMsg(null);
    setBusyId(`m-${statementId}-${journalEntryId}`);
    try {
      const r = await authFetch(`${API}/api/finance/bank-recon/match`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ statement_id: statementId, journal_entry_id: journalEntryId, method }),
      });
      if (!r.ok) {
        const e = await r.json().catch(() => ({}));
        setErrorMsg(e.error || `Failed to confirm match (${r.status})`);
      } else {
        reloadAll();
      }
    } catch (e: any) {
      setErrorMsg(e?.message || "Network error confirming match");
    }
    setBusyId(null);
  };

  // Task #851: performs the actual undo. Kept separate from the confirm flow so
  // the fresh-match fast path can call it directly without opening the dialog.
  const performUnmatch = async (statementId: number) => {
    setErrorMsg(null);
    setBusyId(`u-${statementId}`);
    try {
      const r = await authFetch(`${API}/api/finance/bank-recon/unmatch`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ statement_id: statementId }),
      });
      if (!r.ok) {
        const e = await r.json().catch(() => ({}));
        setErrorMsg(e.error || `Failed to unmatch (${r.status})`);
      } else {
        reloadAll();
      }
    } catch (e: any) {
      setErrorMsg(e?.message || "Network error undoing match");
    }
    setBusyId(null);
  };

  // Task #851: entry point for the "Unmatch" buttons. A confirmed (or aged)
  // match opens a confirmation dialog so an accidental click can't quietly
  // break the books. The one-click flow is preserved only for a fresh mistake:
  // a match made in the last 5 minutes by the current user is undone instantly.
  const requestUnmatch = (row: any) => {
    setErrorMsg(null);
    const matchedAt = row?.matched_at ? new Date(row.matched_at).getTime() : NaN;
    const isFresh = Number.isFinite(matchedAt) && Date.now() - matchedAt < 5 * 60 * 1000;
    const isOwnMatch =
      row?.matched_by != null && user?.id != null && Number(row.matched_by) === Number(user.id);
    if (isFresh && isOwnMatch) {
      performUnmatch(row.statement_id);
      return;
    }
    setUnmatchTarget(row);
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center flex-wrap gap-3">
        <h2 className="font-semibold">Bank Reconciliation</h2>
        <div className="flex items-center gap-2">
          <label className="text-sm text-gray-600" id="bank-recon-account-label">Bank account:</label>
          <SearchableCombobox
            options={bankAccounts.map((a: any) => ({ value: String(a.id), label: `${a.account_code} · ${a.account_name}` }))}
            value={bankId === "" ? "" : String(bankId)}
            onChange={(v) => setBankId(v ? parseInt(v) : "")}
            placeholder="— Select —"
            searchPlaceholder="Search accounts…"
            emptyText="No accounts match."
            ariaLabelledBy="bank-recon-account-label"
          />
          <button onClick={reloadAll} disabled={!bankId} className="px-2 py-1 text-xs border rounded disabled:opacity-50">Refresh</button>
        </div>
      </div>

      {errorMsg && (
        <div className="bg-red-50 border border-red-200 rounded p-2 text-sm text-red-700 flex justify-between">
          <span>{errorMsg}</span>
          <button onClick={() => setErrorMsg(null)} className="text-xs">dismiss</button>
        </div>
      )}

      {bankId === "" ? (
        <p className="text-sm text-gray-500">Pick a bank account to view reconciliation suggestions.</p>
      ) : (
        <>
          <div className="grid md:grid-cols-2 gap-4">
            <div className="bg-white border rounded-lg p-3 space-y-2">
              <div className="flex justify-between items-center">
                <h3 className="font-semibold text-sm">Upload bank statement (CSV)</h3>
                <span className={`text-xs px-2 py-0.5 rounded ${effectiveAutoMatch ? "bg-green-100 text-green-700" : "bg-gray-100 text-gray-600"}`}>
                  Auto-match {effectiveAutoMatch ? "ON" : "OFF"}
                </span>
              </div>
              <p className="text-xs text-gray-500">
                Columns: <code>date</code>, <code>description</code>, <code>cheque</code>, <code>debit</code>, <code>credit</code>, <code>balance</code>.
                Header row required.
              </p>
              <input
                type="file"
                accept=".csv,text/csv"
                onChange={handleStatementUpload}
                disabled={uploadBusy || !bankId}
                className="text-sm"
              />
              {uploadBusy && <p className="text-xs text-gray-500">Uploading…</p>}
              {uploadResult && (
                <div className="text-sm border rounded bg-blue-50 border-blue-200 p-2 space-y-1" data-testid="upload-result">
                  <div>
                    <strong>{uploadResult.inserted}</strong> imported{" · "}
                    <strong className="text-green-700" data-testid="auto-matched-count">{uploadResult.auto_matched}</strong> auto-matched{" · "}
                    <strong className="text-amber-700" data-testid="needs-review-count">{uploadResult.needs_review}</strong> need review
                  </div>
                  {!uploadResult.auto_match_enabled && (
                    <div className="text-xs text-gray-600">
                      Auto-match is disabled for this bank account — every imported line was queued for manual review.
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="bg-white border rounded-lg p-3 space-y-2">
              <h3 className="font-semibold text-sm">Auto-match settings</h3>
              <div className="text-xs text-gray-600">
                High-confidence pairs link automatically with method <code>auto</code>. Tune how forgiving that rule is below.
              </div>
              <label className="flex items-center justify-between text-sm border rounded px-2 py-1.5">
                <span>
                  Org-wide default
                  {settings && !settings.org_default.is_explicit && (
                    <span className="text-xs text-gray-400 ml-1">(implicit)</span>
                  )}
                </span>
                <input
                  type="checkbox"
                  checked={settings?.org_default.auto_match_enabled ?? true}
                  onChange={(e) => updateAutoMatch(null, e.target.checked)}
                  data-testid="org-default-toggle"
                />
              </label>
              <label className="flex items-center justify-between text-sm border rounded px-2 py-1.5">
                <span>
                  Override for this bank account
                  {!accountOverride && (
                    <span className="text-xs text-gray-400 ml-1">(uses org default)</span>
                  )}
                </span>
                <input
                  type="checkbox"
                  checked={accountOverride ? accountOverride.auto_match_enabled : (settings?.org_default.auto_match_enabled ?? true)}
                  onChange={(e) => updateAutoMatch(typeof bankId === "number" ? bankId : null, e.target.checked)}
                  data-testid="bank-override-toggle"
                />
              </label>
              <p className="text-xs text-gray-500">
                Per-account overrides take precedence over the org-wide default.
              </p>

              {/* Task #850: tolerance knobs for the selected bank account. */}
              <div className="border-t pt-2 mt-1 space-y-2" data-testid="tolerance-panel">
                <div className="text-xs font-medium text-gray-700">
                  Match tolerances for this bank account
                </div>
                <label className="flex items-center justify-between text-sm">
                  <span className="text-gray-700">
                    Date window
                    <span className="text-xs text-gray-400 ml-1">days the bank can post late/early</span>
                  </span>
                  <span className="flex items-center gap-1">
                    <input
                      type="number"
                      min={0}
                      max={30}
                      value={tolDraft.date_window_days}
                      onChange={(e) =>
                        setTolDraft((d) => ({ ...d, date_window_days: Math.max(0, Math.min(30, Math.floor(Number(e.target.value) || 0))) }))
                      }
                      className="w-16 border rounded px-1.5 py-0.5 text-right"
                      data-testid="date-window-input"
                    />
                    <span className="text-xs text-gray-400">± days</span>
                  </span>
                </label>
                <label className="flex items-center justify-between text-sm">
                  <span className="text-gray-700">
                    Amount tolerance
                    <span className="text-xs text-gray-400 ml-1">rounding slack on the amount</span>
                  </span>
                  <span className="flex items-center gap-1">
                    <span className="text-xs text-gray-400">±</span>
                    <input
                      type="number"
                      min={0}
                      max={100000}
                      step="0.01"
                      value={tolDraft.amount_tolerance}
                      onChange={(e) =>
                        setTolDraft((d) => ({ ...d, amount_tolerance: Math.max(0, Math.min(100000, Number(e.target.value) || 0)) }))
                      }
                      className="w-20 border rounded px-1.5 py-0.5 text-right"
                      data-testid="amount-tolerance-input"
                    />
                  </span>
                </label>
                <label className="flex items-center justify-between text-sm">
                  <span className="text-gray-700">
                    Require UTR
                    <span className="text-xs text-gray-400 ml-1">cheque-only matches won't auto-link</span>
                  </span>
                  <input
                    type="checkbox"
                    checked={tolDraft.require_utr}
                    onChange={(e) => setTolDraft((d) => ({ ...d, require_utr: e.target.checked }))}
                    data-testid="require-utr-toggle"
                  />
                </label>
                <div className="flex items-center justify-between">
                  <span className="text-xs text-gray-400">
                    {accountOverride ? "Saved as per-account override." : "Saving creates a per-account override."}
                  </span>
                  <button
                    type="button"
                    onClick={saveTolerances}
                    disabled={!tolDirty || tolSaving}
                    className="text-xs px-2 py-1 rounded bg-blue-600 text-white disabled:opacity-40"
                    data-testid="save-tolerances"
                  >
                    {tolSaving ? "Saving…" : "Save tolerances"}
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div className="bg-white border rounded-lg">
            <div className="px-3 py-2 border-b bg-gray-50 flex justify-between items-center">
              <h3 className="font-semibold text-sm">Suggested matches</h3>
              <span className="text-xs text-gray-500">{suggestions?.length || 0} suggestion(s)</span>
            </div>
            <div className="overflow-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-gray-50">
                  <tr className="text-xs text-gray-500 uppercase">
                    <th className="px-3 py-2">Direction</th>
                    <th className="px-3 py-2">Statement Date</th>
                    <th className="px-3 py-2">Statement Description</th>
                    <th className="px-3 py-2">Journal / Receipt</th>
                    <th className="px-3 py-2">Counterparty</th>
                    <th className="px-3 py-2 text-right">Amount</th>
                    <th className="px-3 py-2">Match On</th>
                    <th className="px-3 py-2 text-right">Score</th>
                    <th className="px-3 py-2">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {suggestions?.map((s: any) => {
                    const isIncoming = s.direction === "incoming";
                    const counterparty = isIncoming ? (s.customer_name || "-") : (s.supplier_name || "-");
                    return (
                      <tr key={`${s.statement_id}-${s.journal_entry_id}`} className="border-b">
                        <td className="px-3 py-2">
                          <span className={`px-1.5 py-0.5 text-[10px] uppercase rounded font-semibold ${isIncoming ? "bg-green-100 text-green-700" : "bg-amber-100 text-amber-700"}`}>
                            {isIncoming ? "In" : "Out"}
                          </span>
                        </td>
                        <td className="px-3 py-2">{formatDate(s.statement_date)}</td>
                        <td className="px-3 py-2 max-w-xs truncate" title={s.statement_description}>{s.statement_description || "-"} {s.statement_cheque_number ? `· chq ${s.statement_cheque_number}` : ""}</td>
                        <td className="px-3 py-2 font-mono text-xs">{s.payment_number || s.entry_number}<div className="text-gray-500">{formatDate(s.payment_date)}{s.payment_mode ? ` · ${s.payment_mode}` : ""}{s.utr_number ? ` · ${isIncoming ? "ref" : "UTR"} ${s.utr_number}` : ""}{s.cheque_number ? ` · chq ${s.cheque_number}` : ""}</div></td>
                        <td className="px-3 py-2">{counterparty}</td>
                        <td className="px-3 py-2 text-right">{formatINR(s.amount)}</td>
                        <td className="px-3 py-2 text-xs text-gray-600">{(s.reasons || []).join(", ")}</td>
                        <td className="px-3 py-2 text-right">{s.score}</td>
                        <td className="px-3 py-2">
                          <button
                            disabled={busyId === `m-${s.statement_id}-${s.journal_entry_id}`}
                            onClick={() => confirmMatch(s.statement_id, s.journal_entry_id, "suggested")}
                            className="px-2 py-1 text-xs bg-primary text-white rounded disabled:opacity-50"
                          >Confirm</button>
                        </td>
                      </tr>
                    );
                  })}
                  {(!suggestions || suggestions.length === 0) && (
                    <tr><td colSpan={9} className="px-3 py-6 text-center text-gray-400">No suggestions found</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="bg-white border rounded-lg" data-testid="auto-matched-panel">
            <div className="px-3 py-2 border-b bg-gray-50 flex justify-between items-center flex-wrap gap-2">
              <div>
                <h3 className="font-semibold text-sm">Recently auto-matched</h3>
                <p className="text-xs text-gray-500">High-confidence links made without review — spot-check and undo if needed.</p>
              </div>
              <div className="flex items-center gap-2">
                <label className="text-xs text-gray-600" htmlFor="auto-matched-days">Window:</label>
                <select
                  id="auto-matched-days"
                  className="text-xs border rounded px-2 py-1 bg-white"
                  value={autoMatchedDays}
                  onChange={(e) => setAutoMatchedDays(Number(e.target.value))}
                  data-testid="auto-matched-days"
                >
                  <option value={1}>Last 24 hours</option>
                  <option value={7}>Last 7 days</option>
                  <option value={30}>Last 30 days</option>
                  <option value={90}>Last 90 days</option>
                </select>
                <span className="text-xs text-gray-500" data-testid="auto-matched-count-panel">{autoMatchedRows?.length || 0} match(es)</span>
              </div>
            </div>
            <div className="overflow-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-gray-50">
                  <tr className="text-xs text-gray-500 uppercase">
                    <th className="px-3 py-2">Statement Date</th>
                    <th className="px-3 py-2">Statement Description</th>
                    <th className="px-3 py-2">Linked Payment</th>
                    <th className="px-3 py-2">Supplier</th>
                    <th className="px-3 py-2 text-right">Amount</th>
                    <th className="px-3 py-2">Matched</th>
                    <th className="px-3 py-2">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {autoMatchedRows?.map((m: any) => (
                    <tr key={m.statement_id} className="border-b" data-testid={`auto-matched-row-${m.statement_id}`}>
                      <td className="px-3 py-2">{formatDate(m.statement_date)}</td>
                      <td className="px-3 py-2 max-w-xs truncate" title={m.statement_description}>{m.statement_description || "-"} {m.statement_cheque_number ? `· chq ${m.statement_cheque_number}` : ""}</td>
                      <td className="px-3 py-2 font-mono text-xs">{m.payment_number || m.entry_number || "-"}<div className="text-gray-500">{m.payment_date ? formatDate(m.payment_date) : (m.entry_date ? formatDate(m.entry_date) : "")}{m.payment_mode ? ` · ${m.payment_mode}` : ""}{m.utr_number ? ` · UTR ${m.utr_number}` : ""}{m.payment_cheque_number ? ` · chq ${m.payment_cheque_number}` : ""}</div></td>
                      <td className="px-3 py-2">{m.supplier_name || "-"}</td>
                      <td className="px-3 py-2 text-right">{formatINR(Number(m.statement_debit_amount || 0) > 0 ? m.statement_debit_amount : m.statement_credit_amount)}</td>
                      <td className="px-3 py-2 text-xs text-gray-600">
                        {m.matched_at ? formatDate(m.matched_at) : "-"}
                        <div className="text-gray-400">auto{m.matched_by_name ? ` · ${m.matched_by_name}` : ""}</div>
                      </td>
                      <td className="px-3 py-2">
                        <button
                          disabled={busyId === `u-${m.statement_id}`}
                          onClick={() => requestUnmatch(m)}
                          className="px-2 py-1 text-xs border border-red-300 text-red-700 rounded hover:bg-red-50 disabled:opacity-50"
                        >Unmatch</button>
                      </td>
                    </tr>
                  ))}
                  {(!autoMatchedRows || autoMatchedRows.length === 0) && (
                    <tr><td colSpan={7} className="px-3 py-6 text-center text-gray-400">No auto-matched entries in this window</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="bg-white border rounded-lg">
            <div className="px-3 py-2 border-b bg-gray-50 flex justify-between items-center">
              <h3 className="font-semibold text-sm">Matched lines</h3>
              <span className="text-xs text-gray-500">{matchedRows?.length || 0} match(es)</span>
            </div>
            <div className="overflow-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-gray-50">
                  <tr className="text-xs text-gray-500 uppercase">
                    <th className="px-3 py-2">Statement Date</th>
                    <th className="px-3 py-2">Statement Description</th>
                    <th className="px-3 py-2">Linked Payment</th>
                    <th className="px-3 py-2">Supplier</th>
                    <th className="px-3 py-2 text-right">Amount</th>
                    <th className="px-3 py-2">Matched</th>
                    <th className="px-3 py-2">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {matchedRows?.map((m: any) => (
                    <tr key={m.statement_id} className="border-b">
                      <td className="px-3 py-2">{formatDate(m.statement_date)}</td>
                      <td className="px-3 py-2 max-w-xs truncate" title={m.statement_description}>{m.statement_description || "-"} {m.statement_cheque_number ? `· chq ${m.statement_cheque_number}` : ""}</td>
                      <td className="px-3 py-2 font-mono text-xs">{m.payment_number || m.entry_number || "-"}<div className="text-gray-500">{m.payment_date ? formatDate(m.payment_date) : (m.entry_date ? formatDate(m.entry_date) : "")}{m.payment_mode ? ` · ${m.payment_mode}` : ""}{m.utr_number ? ` · UTR ${m.utr_number}` : ""}{m.payment_cheque_number ? ` · chq ${m.payment_cheque_number}` : ""}</div></td>
                      <td className="px-3 py-2">{m.supplier_name || "-"}</td>
                      <td className="px-3 py-2 text-right">{formatINR(Number(m.statement_debit_amount || 0) > 0 ? m.statement_debit_amount : m.statement_credit_amount)}</td>
                      <td className="px-3 py-2 text-xs text-gray-600">
                        {m.matched_at ? formatDate(m.matched_at) : "-"}
                        {m.match_method ? <div className="text-gray-400">{m.match_method}{m.matched_by_name ? ` · ${m.matched_by_name}` : ""}</div> : null}
                      </td>
                      <td className="px-3 py-2">
                        <button
                          disabled={busyId === `u-${m.statement_id}`}
                          onClick={() => requestUnmatch(m)}
                          className="px-2 py-1 text-xs border border-red-300 text-red-700 rounded hover:bg-red-50 disabled:opacity-50"
                        >Unmatch</button>
                      </td>
                    </tr>
                  ))}
                  {(!matchedRows || matchedRows.length === 0) && (
                    <tr><td colSpan={7} className="px-3 py-6 text-center text-gray-400">No matched lines yet</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Task #852: audit feed so finance leads can answer "who undid this
              match, and when" without opening the database. */}
          <div className="bg-white border rounded-lg" data-testid="unmatch-history-panel">
            <div className="px-3 py-2 border-b bg-gray-50 flex justify-between items-center">
              <h3 className="font-semibold text-sm">Recent unmatches</h3>
              <span className="text-xs text-gray-500" data-testid="unmatch-history-count">{unmatchHistory?.length || 0} event(s)</span>
            </div>
            <div className="overflow-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-gray-50">
                  <tr className="text-xs text-gray-500 uppercase">
                    <th className="px-3 py-2">When</th>
                    <th className="px-3 py-2">User</th>
                    <th className="px-3 py-2">Statement</th>
                    <th className="px-3 py-2 text-right">Amount</th>
                    <th className="px-3 py-2">Unlinked from</th>
                  </tr>
                </thead>
                <tbody>
                  {unmatchHistory?.map((h: any, i: number) => (
                    <tr key={`${h.statement_id}-${h.unmatched_at}-${i}`} className="border-b" data-testid={`unmatch-history-row-${h.statement_id}`}>
                      <td className="px-3 py-2 text-xs text-gray-600 whitespace-nowrap">{h.unmatched_at ? formatDateTime(h.unmatched_at) : "-"}</td>
                      <td className="px-3 py-2">{h.user_name || "Unknown"}</td>
                      <td className="px-3 py-2 max-w-xs truncate" title={h.statement_description || `Statement #${h.statement_id}`}>
                        <span className="font-mono text-xs text-gray-500">#{h.statement_id}</span>{" "}
                        {h.statement_description || "(statement removed)"}
                        {h.statement_cheque_number ? ` · chq ${h.statement_cheque_number}` : ""}
                        {h.statement_date ? <div className="text-xs text-gray-400">{formatDate(h.statement_date)}</div> : null}
                      </td>
                      <td className="px-3 py-2 text-right">{formatINR(Number(h.statement_debit_amount || 0) > 0 ? h.statement_debit_amount : h.statement_credit_amount)}</td>
                      <td className="px-3 py-2 font-mono text-xs text-gray-600">{h.previous_journal_entry_id ? `Journal #${h.previous_journal_entry_id}` : "-"}</td>
                    </tr>
                  ))}
                  {(!unmatchHistory || unmatchHistory.length === 0) && (
                    <tr><td colSpan={5} className="px-3 py-6 text-center text-gray-400">No unmatch events recorded for this account</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="grid md:grid-cols-2 gap-4">
            <div className="bg-white border rounded-lg">
              <div className="px-3 py-2 border-b bg-gray-50 flex justify-between items-center">
                <h3 className="font-semibold text-sm">Unmatched bank statement lines</h3>
                <span className="text-xs text-gray-500">{unmatchedStmts?.length || 0} row(s)</span>
              </div>
              <div className="overflow-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-gray-50">
                    <tr className="text-xs text-gray-500 uppercase">
                      <th className="px-3 py-2">Date</th>
                      <th className="px-3 py-2">Description</th>
                      <th className="px-3 py-2">Cheque</th>
                      <th className="px-3 py-2 text-right">Debit</th>
                      <th className="px-3 py-2 text-right">Credit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {unmatchedStmts?.map((r: any) => (
                      <tr key={r.id} className="border-b">
                        <td className="px-3 py-2">{formatDate(r.transaction_date)}</td>
                        <td className="px-3 py-2 max-w-xs truncate" title={r.description}>{r.description || "-"}</td>
                        <td className="px-3 py-2 font-mono text-xs">{r.cheque_number || "-"}</td>
                        <td className="px-3 py-2 text-right">{Number(r.debit_amount || 0) > 0 ? formatINR(r.debit_amount) : "-"}</td>
                        <td className="px-3 py-2 text-right">{Number(r.credit_amount || 0) > 0 ? formatINR(r.credit_amount) : "-"}</td>
                      </tr>
                    ))}
                    {(!unmatchedStmts || unmatchedStmts.length === 0) && (
                      <tr><td colSpan={5} className="px-3 py-6 text-center text-gray-400">No unmatched statement rows</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="bg-white border rounded-lg">
              <div className="px-3 py-2 border-b bg-gray-50 flex justify-between items-center">
                <h3 className="font-semibold text-sm">Posted journals awaiting reconciliation</h3>
                <span className="text-xs text-gray-500">{unmatchedPayments?.length || 0} entry(ies)</span>
              </div>
              <div className="overflow-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-gray-50">
                    <tr className="text-xs text-gray-500 uppercase">
                      <th className="px-3 py-2">Dir</th>
                      <th className="px-3 py-2">Date</th>
                      <th className="px-3 py-2">Entry</th>
                      <th className="px-3 py-2">Counterparty</th>
                      <th className="px-3 py-2">Ref</th>
                      <th className="px-3 py-2 text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {unmatchedPayments?.map((p: any) => {
                      const isIncoming = p.direction === "incoming";
                      const counterparty = isIncoming ? (p.customer_name || p.narration || "-") : (p.supplier_name || "-");
                      const date = isIncoming ? p.entry_date : p.payment_date;
                      const ref = isIncoming
                        ? [p.payment_mode, p.payment_reference ? `ref ${p.payment_reference}` : null].filter(Boolean).join(" · ")
                        : [p.payment_mode, p.utr_number ? `UTR ${p.utr_number}` : null, p.cheque_number ? `chq ${p.cheque_number}` : null].filter(Boolean).join(" · ");
                      const amount = isIncoming ? p.bank_debit_amount : (p.bank_credit_amount || p.net_amount);
                      const number = isIncoming ? (p.receipt_number || p.entry_number) : (p.payment_number || p.entry_number);
                      return (
                        <tr key={p.journal_entry_id} className="border-b">
                          <td className="px-3 py-2">
                            <span className={`px-1.5 py-0.5 text-[10px] uppercase rounded font-semibold ${isIncoming ? "bg-green-100 text-green-700" : "bg-amber-100 text-amber-700"}`}>
                              {isIncoming ? "In" : "Out"}
                            </span>
                          </td>
                          <td className="px-3 py-2">{formatDate(date)}</td>
                          <td className="px-3 py-2 font-mono text-xs">{number}</td>
                          <td className="px-3 py-2">{counterparty}</td>
                          <td className="px-3 py-2 text-xs text-gray-600">{ref || "-"}</td>
                          <td className="px-3 py-2 text-right">{formatINR(amount)}</td>
                        </tr>
                      );
                    })}
                    {(!unmatchedPayments || unmatchedPayments.length === 0) && (
                      <tr><td colSpan={6} className="px-3 py-6 text-center text-gray-400">No posted journals waiting</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </>
      )}

      {unmatchTarget && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-4 overflow-auto"
          onClick={() => setUnmatchTarget(null)}
          data-testid="unmatch-confirm-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="unmatch-confirm-title"
        >
          <div
            className="bg-white rounded-lg shadow-xl w-full max-w-md mt-16 p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div>
              <h3 id="unmatch-confirm-title" className="text-sm font-semibold text-red-700">Undo this confirmed match?</h3>
              <p className="text-xs text-gray-500 mt-0.5">
                This unlinks the bank statement line from its journal so it returns
                to the unmatched queue. You can re-match it afterwards.
              </p>
            </div>

            <dl className="border rounded-lg divide-y text-sm" data-testid="unmatch-confirm-details">
              <div className="flex justify-between px-3 py-2">
                <dt className="text-gray-500">Statement date</dt>
                <dd className="font-medium">{unmatchTarget.statement_date ? formatDate(unmatchTarget.statement_date) : "—"}</dd>
              </div>
              <div className="flex justify-between px-3 py-2">
                <dt className="text-gray-500">Amount</dt>
                <dd className="font-medium">
                  {formatINR(Number(unmatchTarget.statement_debit_amount || 0) > 0 ? unmatchTarget.statement_debit_amount : unmatchTarget.statement_credit_amount)}
                </dd>
              </div>
              <div className="flex justify-between px-3 py-2">
                <dt className="text-gray-500">Matched payment</dt>
                <dd className="font-mono text-xs">{unmatchTarget.payment_number || unmatchTarget.entry_number || "—"}</dd>
              </div>
              {unmatchTarget.supplier_name && (
                <div className="flex justify-between px-3 py-2">
                  <dt className="text-gray-500">Supplier</dt>
                  <dd className="font-medium">{unmatchTarget.supplier_name}</dd>
                </div>
              )}
            </dl>

            <div className="flex justify-end gap-2">
              <button
                onClick={() => setUnmatchTarget(null)}
                className="px-3 py-1.5 text-sm border rounded"
                data-testid="unmatch-confirm-cancel"
              >Cancel</button>
              <button
                disabled={busyId === `u-${unmatchTarget.statement_id}`}
                onClick={() => {
                  const id = unmatchTarget.statement_id;
                  setUnmatchTarget(null);
                  performUnmatch(id);
                }}
                className="px-3 py-1.5 text-sm bg-red-600 text-white rounded hover:bg-red-700 disabled:opacity-50"
                data-testid="unmatch-confirm-submit"
              >Unmatch</button>
            </div>
          </div>
        </div>
      )}

      <div className="bg-white border rounded-lg overflow-auto">
        <div className="px-3 py-2 border-b bg-gray-50">
          <h3 className="font-semibold text-sm">Reconciliation history</h3>
        </div>
        <table className="w-full text-sm text-left">
          <thead className="bg-gray-50"><tr className="text-xs text-gray-500 uppercase"><th className="px-3 py-2">Bank Account</th><th className="px-3 py-2">Recon Date</th><th className="px-3 py-2 text-right">Bank Balance</th><th className="px-3 py-2 text-right">System Balance</th><th className="px-3 py-2 text-right">Difference</th><th className="px-3 py-2">Status</th></tr></thead>
          <tbody>
            {history?.map((h: any) => (
              <tr key={h.id} className="border-b"><td className="px-3 py-2">{h.bank_name}</td><td className="px-3 py-2">{formatDate(h.reconciliation_date)}</td><td className="px-3 py-2 text-right">{formatINR(h.bank_closing_balance)}</td><td className="px-3 py-2 text-right">{formatINR(h.system_closing_balance)}</td><td className="px-3 py-2 text-right font-medium">{formatINR(h.difference)}</td><td className="px-3 py-2 capitalize">{h.status}</td></tr>
            ))}
            {(!history || history.length === 0) && <tr><td colSpan={6} className="px-3 py-6 text-center text-gray-400">No reconciliations completed</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function CorporateTab() {
  const { data: corps, reload } = useFetch<any[]>("/api/finance/corporate");
  const { data: outstanding } = useFetch<any[]>("/api/finance/corporate/outstanding");
  const [showForm, setShowForm] = useState(false);
  const { accessToken } = useAuth();
  const [form, setForm] = useState({ company_name: "", gstin: "", pan: "", hr_contact_name: "", hr_contact_email: "", hr_contact_phone: "", credit_limit: "0", credit_days: "30", discount_percent: "0" });

  const handleSave = async () => {
    const resp = await authFetch(`${API}/api/finance/corporate`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ ...form, credit_limit: parseFloat(form.credit_limit), credit_days: parseInt(form.credit_days), discount_percent: parseFloat(form.discount_percent) }),
    });
    if (resp.ok) { setShowForm(false); reload(); }
    else { try { const e = await resp.json(); alert(e.error || "Failed to save"); } catch { alert("Failed to save corporate client"); } }
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h2 className="font-semibold">Corporate Clients</h2>
        <button onClick={() => setShowForm(!showForm)} className="px-3 py-1.5 text-sm bg-primary text-white rounded">{showForm ? "Cancel" : "+ Add Corporate"}</button>
      </div>
      {showForm && (
        <div className="bg-white border rounded-lg p-4 grid grid-cols-3 gap-3">
          <input placeholder="Company Name *" value={form.company_name} onChange={e => setForm({ ...form, company_name: e.target.value })} className="border rounded px-3 py-1.5 text-sm" />
          <input placeholder="GSTIN" value={form.gstin} onChange={e => setForm({ ...form, gstin: e.target.value })} className="border rounded px-3 py-1.5 text-sm" />
          <input placeholder="PAN" value={form.pan} onChange={e => setForm({ ...form, pan: e.target.value })} className="border rounded px-3 py-1.5 text-sm" />
          <input placeholder="HR Contact" value={form.hr_contact_name} onChange={e => setForm({ ...form, hr_contact_name: e.target.value })} className="border rounded px-3 py-1.5 text-sm" />
          <input placeholder="HR Email" value={form.hr_contact_email} onChange={e => setForm({ ...form, hr_contact_email: e.target.value })} className="border rounded px-3 py-1.5 text-sm" />
          <input placeholder="HR Phone" value={form.hr_contact_phone} onChange={e => setForm({ ...form, hr_contact_phone: e.target.value })} className="border rounded px-3 py-1.5 text-sm" />
          <input placeholder="Credit Limit" type="number" value={form.credit_limit} onChange={e => setForm({ ...form, credit_limit: e.target.value })} className="border rounded px-3 py-1.5 text-sm" />
          <input placeholder="Credit Days" type="number" value={form.credit_days} onChange={e => setForm({ ...form, credit_days: e.target.value })} className="border rounded px-3 py-1.5 text-sm" />
          <input placeholder="Discount %" type="number" value={form.discount_percent} onChange={e => setForm({ ...form, discount_percent: e.target.value })} className="border rounded px-3 py-1.5 text-sm" />
          <button onClick={handleSave} className="bg-primary text-white rounded px-3 py-1.5 text-sm col-span-3">Save</button>
        </div>
      )}
      {outstanding && outstanding.length > 0 && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {outstanding.map((o: any) => <KPICard key={o.id} title={o.company_name} value={formatINR(o.total_outstanding)} sub={`${o.invoice_count} invoices`} />)}
        </div>
      )}
      <div className="bg-white border rounded-lg overflow-auto">
        <table className="w-full text-sm text-left">
          <thead className="bg-gray-50"><tr className="text-xs text-gray-500 uppercase"><th className="px-3 py-2">Code</th><th className="px-3 py-2">Company</th><th className="px-3 py-2">GSTIN</th><th className="px-3 py-2">HR Contact</th><th className="px-3 py-2 text-right">Credit Limit</th><th className="px-3 py-2 text-right">Outstanding</th><th className="px-3 py-2">Active</th></tr></thead>
          <tbody>
            {corps?.map((c: any) => (
              <tr key={c.id} className="border-b"><td className="px-3 py-2 font-mono text-xs">{c.company_code}</td><td className="px-3 py-2">{c.company_name}</td><td className="px-3 py-2">{c.gstin || "-"}</td><td className="px-3 py-2">{c.hr_contact_name}</td><td className="px-3 py-2 text-right">{formatINR(c.credit_limit)}</td><td className="px-3 py-2 text-right">{formatINR(c.current_outstanding)}</td><td className="px-3 py-2">{c.is_active ? "Yes" : "No"}</td></tr>
            ))}
            {(!corps || corps.length === 0) && <tr><td colSpan={7} className="px-3 py-6 text-center text-gray-400">No corporate clients</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function AiInsightsTab() {
  const { data: arRisk } = useFetch<any>("/api/finance/ai/ar-risk");
  const { data: cashFlow } = useFetch<any>("/api/finance/ai/cash-flow-forecast");
  const { data: budgetAdv } = useFetch<any>("/api/finance/ai/budget-advisory");
  const { accessToken } = useAuth();

  const [forecastLoading, setForecastLoading] = useState(false);
  const [forecastData, setForecastData] = useState<any>(null);

  const loadForecast = useCallback(async () => {
    setForecastLoading(true);
    try {
      const r = await authFetch(`${API}/api/finance/ai/revenue-forecast`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({}),
      });
      if (r.ok) setForecastData(await r.json());
    } catch (e) {}
    setForecastLoading(false);
  }, [accessToken]);

  useEffect(() => { loadForecast(); }, [loadForecast]);

  return (
    <div className="space-y-6">
      <h2 className="font-semibold">AI-Powered Financial Insights</h2>

      <div className="grid md:grid-cols-2 gap-6">
        <div className="bg-white border rounded-lg p-4">
          <h3 className="font-semibold text-sm mb-3">Revenue Forecast (30 days)</h3>
          {forecastData ? (
            <div className="space-y-2">
              <div className="flex justify-between text-sm"><span>Avg Daily Revenue</span><span className="font-bold">{formatINR(forecastData.avg_daily_revenue)}</span></div>
              <div className="flex justify-between text-sm"><span>30-Day Forecast</span><span className="font-bold">{formatINR(forecastData.forecast_30_days)}</span></div>
              <div className="flex justify-between text-sm text-gray-500"><span>Range</span><span>{formatINR(forecastData.forecast_range?.lower)} - {formatINR(forecastData.forecast_range?.upper)}</span></div>
              <div className="flex justify-between text-sm text-gray-500"><span>Confidence</span><span>{Math.round((forecastData.confidence || 0) * 100)}%</span></div>
              <div className="mt-2 pt-2 border-t">
                {forecastData.insights?.map((i: string, idx: number) => <p key={idx} className="text-xs text-gray-600">{i}</p>)}
              </div>
            </div>
          ) : <p className="text-sm text-gray-400">{forecastLoading ? "Generating forecast..." : "No forecast available"}</p>}
        </div>

        <div className="bg-white border rounded-lg p-4">
          <h3 className="font-semibold text-sm mb-3">AR Risk Analysis</h3>
          {arRisk ? (
            <div className="space-y-2">
              <div className="flex justify-between text-sm"><span>Total at Risk</span><span className="font-bold text-red-600">{formatINR(arRisk.total_at_risk)}</span></div>
              <div className="flex justify-between text-sm"><span>High Risk Bills</span><span>{arRisk.high_risk_bills?.length || 0}</span></div>
              <div className="mt-2 pt-2 border-t">
                {arRisk.insights?.map((i: string, idx: number) => <p key={idx} className="text-xs text-gray-600">{i}</p>)}
              </div>
            </div>
          ) : <p className="text-sm text-gray-400">Loading...</p>}
        </div>

        <div className="bg-white border rounded-lg p-4">
          <h3 className="font-semibold text-sm mb-3">Cash Flow Forecast</h3>
          {cashFlow ? (
            <div className="space-y-2">
              <div className="flex justify-between text-sm"><span>Current Cash</span><span className="font-bold">{formatINR(cashFlow.current_cash_position)}</span></div>
              <div className="flex justify-between text-sm"><span>Avg Daily Inflow</span><span>{formatINR(cashFlow.avg_daily_inflow)}</span></div>
              <div className="flex justify-between text-sm"><span>Stress Points</span><span>{cashFlow.stress_points?.length || 0} days</span></div>
              <div className="mt-2 pt-2 border-t">
                {cashFlow.insights?.map((i: string, idx: number) => <p key={idx} className="text-xs text-gray-600">{i}</p>)}
              </div>
            </div>
          ) : <p className="text-sm text-gray-400">Loading...</p>}
        </div>

        <div className="bg-white border rounded-lg p-4">
          <h3 className="font-semibold text-sm mb-3">Budget Advisory</h3>
          {budgetAdv ? (
            <div className="space-y-2">
              <div className="flex justify-between text-sm"><span>Over-Budget Items</span><span className={budgetAdv.over_budget_count > 0 ? "font-bold text-red-600" : ""}>{budgetAdv.over_budget_count}</span></div>
              <div className="mt-2 pt-2 border-t">
                {budgetAdv.insights?.map((i: string, idx: number) => <p key={idx} className="text-xs text-gray-600">{i}</p>)}
              </div>
            </div>
          ) : <p className="text-sm text-gray-400">Loading...</p>}
        </div>
      </div>
    </div>
  );
}

type Tolerance = {
  id?: number;
  org_id?: number;
  branch_id: number | null;
  qty_tolerance_pct: number | string;
  price_tolerance_pct: number | string;
  total_tolerance_pct: number | string;
  qty_tolerance_abs: number | string;
  price_tolerance_abs: number | string;
  total_tolerance_abs: number | string;
};

type ToleranceFieldKey =
  | "qty_tolerance_pct"
  | "qty_tolerance_abs"
  | "price_tolerance_pct"
  | "price_tolerance_abs"
  | "total_tolerance_pct"
  | "total_tolerance_abs";

const TOL_FIELDS: { key: ToleranceFieldKey; label: string; suffix: string }[] = [
  { key: "qty_tolerance_pct", label: "Qty %", suffix: "%" },
  { key: "qty_tolerance_abs", label: "Qty Abs", suffix: "" },
  { key: "price_tolerance_pct", label: "Price %", suffix: "%" },
  { key: "price_tolerance_abs", label: "Price Abs", suffix: "" },
  { key: "total_tolerance_pct", label: "Total %", suffix: "%" },
  { key: "total_tolerance_abs", label: "Total Abs", suffix: "" },
];

type TolerancePutBody = { branch_id: number | null } & Record<ToleranceFieldKey, number | null>;

const getPrevTol = (h: ToleranceHistory, key: ToleranceFieldKey): number | null =>
  h[`prev_${key}` as `prev_${ToleranceFieldKey}`];
const getNewTol = (h: ToleranceHistory, key: ToleranceFieldKey): number | null =>
  h[`new_${key}` as `new_${ToleranceFieldKey}`];

type ToleranceHistory = {
  id: number;
  branch_id: number | null;
  action: string;
  prev_qty_tolerance_pct: number | null;
  prev_price_tolerance_pct: number | null;
  prev_total_tolerance_pct: number | null;
  prev_qty_tolerance_abs: number | null;
  prev_price_tolerance_abs: number | null;
  prev_total_tolerance_abs: number | null;
  new_qty_tolerance_pct: number | null;
  new_price_tolerance_pct: number | null;
  new_total_tolerance_pct: number | null;
  new_qty_tolerance_abs: number | null;
  new_price_tolerance_abs: number | null;
  new_total_tolerance_abs: number | null;
  changed_by: number | null;
  changed_by_name: string | null;
  changed_at: string;
};

function MatchTolerancesTab() {
  const { accessToken } = useAuth();
  const { data: tolData, loading, error, reload } = useFetch<{ records: Tolerance[]; effective: any; defaults: any }>("/api/finance/match-tolerances");
  const { data: branches } = useFetch<any[]>("/api/auth/branches");
  const [historyFilter, setHistoryFilter] = useState<{ branch: string; from: string; to: string }>({ branch: "", from: "", to: "" });
  const historyQuery = (() => {
    const p = new URLSearchParams({ limit: "50" });
    if (historyFilter.branch) p.set("branch_id", historyFilter.branch);
    if (historyFilter.from) p.set("from_date", historyFilter.from);
    if (historyFilter.to) p.set("to_date", historyFilter.to);
    return p.toString();
  })();
  const { data: historyData, reload: reloadHistory } = useFetch<{ records: ToleranceHistory[] }>(`/api/finance/match-tolerances/history?${historyQuery}`, [historyQuery]);
  const [exporting, setExporting] = useState<null | "csv" | "xlsx">(null);
  const [drafts, setDrafts] = useState<Record<string, Tolerance>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const downloadHistory = async (format: "csv" | "xlsx") => {
    setExporting(format);
    setMsg(null);
    try {
      const p = new URLSearchParams({ format });
      if (historyFilter.branch) p.set("branch_id", historyFilter.branch);
      if (historyFilter.from) p.set("from_date", historyFilter.from);
      if (historyFilter.to) p.set("to_date", historyFilter.to);
      const r = await authFetch(`${API}/api/finance/match-tolerances/history?${p.toString()}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!r.ok) {
        const e = await r.json().catch(() => ({}));
        setMsg(e.error || `Failed to export (${r.status})`);
        return;
      }
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `match-tolerances-history-${new Date().toISOString().slice(0, 10)}.${format}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e: any) {
      setMsg(e.message || "Network error");
    } finally {
      setExporting(null);
    }
  };

  const keyFor = (b: number | null) => (b == null ? "org" : `b-${b}`);

  const resolveBranchName = (id: number | null) => {
    if (id == null) return "Org default";
    const b = (branches || []).find((x: any) => x.id === id);
    return b?.branch_name || b?.name || `Branch #${id}`;
  };

  useEffect(() => {
    if (!tolData) return;
    const next: Record<string, Tolerance> = {};
    for (const r of tolData.records) next[keyFor(r.branch_id)] = { ...r };
    setDrafts(next);
  }, [tolData]);

  const blankFromDefaults = (branch_id: number | null): Tolerance => ({
    branch_id,
    qty_tolerance_pct: tolData?.defaults?.qty_tolerance_pct ?? 0,
    price_tolerance_pct: tolData?.defaults?.price_tolerance_pct ?? 0,
    total_tolerance_pct: tolData?.defaults?.total_tolerance_pct ?? 0,
    qty_tolerance_abs: tolData?.defaults?.qty_tolerance_abs ?? 0,
    price_tolerance_abs: tolData?.defaults?.price_tolerance_abs ?? 0,
    total_tolerance_abs: tolData?.defaults?.total_tolerance_abs ?? 0,
  });

  const getDraft = (branch_id: number | null): Tolerance => {
    const k = keyFor(branch_id);
    return drafts[k] || blankFromDefaults(branch_id);
  };

  const updateField = (branch_id: number | null, field: keyof Tolerance, value: string) => {
    const k = keyFor(branch_id);
    const cur = drafts[k] || blankFromDefaults(branch_id);
    setDrafts({ ...drafts, [k]: { ...cur, [field]: value } });
  };

  const save = async (branch_id: number | null) => {
    const k = keyFor(branch_id);
    const d = drafts[k];
    if (!d) return;
    setSavingKey(k);
    setMsg(null);
    try {
      const body: any = { branch_id };
      for (const { key } of TOL_FIELDS) {
        const v = (d as any)[key];
        body[key] = v === "" || v == null ? null : Number(v);
        if (body[key] != null && (!Number.isFinite(body[key]) || body[key] < 0)) {
          setMsg(`Invalid value for ${String(key)}`);
          setSavingKey(null);
          return;
        }
      }
      const r = await authFetch(`${API}/api/finance/match-tolerances`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify(body),
      });
      if (r.ok) {
        setMsg(branch_id == null ? "Org defaults saved" : "Branch override saved");
        reload();
        reloadHistory();
      } else {
        const e = await r.json().catch(() => ({}));
        setMsg(e.error || `Failed to save (${r.status})`);
      }
    } catch (e: any) {
      setMsg(e.message || "Network error");
    }
    setSavingKey(null);
  };

  const [removeConfirm, setRemoveConfirm] = useState<number | null>(null);
  const remove = async (branch_id: number) => {
    const k = keyFor(branch_id);
    setSavingKey(k);
    setMsg(null);
    try {
      const r = await authFetch(`${API}/api/finance/match-tolerances?branch_id=${branch_id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (r.ok) {
        setDrafts(prev => { const next = { ...prev }; delete next[k]; return next; });
        setMsg("Branch override removed; org default will apply");
        reload();
        reloadHistory();
      } else {
        const e = await r.json().catch(() => ({}));
        setMsg(e.error || `Failed (${r.status})`);
      }
    } catch (e: any) { setMsg(e.message || "Network error"); }
    setSavingKey(null);
  };

  const [restoringId, setRestoringId] = useState<number | null>(null);
  const [restoreConfirm, setRestoreConfirm] = useState<ToleranceHistory | null>(null);
  const restoreFromHistory = async (h: ToleranceHistory) => {
    if (h.branch_id == null) return;
    const branch_id = h.branch_id;
    setRestoringId(h.id);
    setMsg(null);
    try {
      const body: any = { branch_id };
      for (const { key } of TOL_FIELDS) {
        const v = getPrevTol(h, key);
        body[key] = v == null ? null : Number(v);
      }
      const r = await authFetch(`${API}/api/finance/match-tolerances`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify(body),
      });
      if (r.ok) {
        setMsg("Branch override restored");
        reload();
        reloadHistory();
      } else {
        const e = await r.json().catch(() => ({}));
        setMsg(e.error || `Failed to restore (${r.status})`);
      }
    } catch (e: any) {
      setMsg(e.message || "Network error");
    }
    setRestoringId(null);
  };

  const prevValueFor = (h: ToleranceHistory, key: ToleranceFieldKey): number | null => {
    return h[`prev_${key}`];
  };

  const revertFromHistory = async (h: ToleranceHistory) => {
    const scopeLabel = h.branch_id == null ? "the org defaults" : "this branch override";
    if (!confirm(`Revert ${scopeLabel} to the previous values from this history row?`)) return;
    setRestoringId(h.id);
    setMsg(null);
    try {
      const body: TolerancePutBody = {
        branch_id: h.branch_id,
        qty_tolerance_pct: prevValueFor(h, "qty_tolerance_pct"),
        qty_tolerance_abs: prevValueFor(h, "qty_tolerance_abs"),
        price_tolerance_pct: prevValueFor(h, "price_tolerance_pct"),
        price_tolerance_abs: prevValueFor(h, "price_tolerance_abs"),
        total_tolerance_pct: prevValueFor(h, "total_tolerance_pct"),
        total_tolerance_abs: prevValueFor(h, "total_tolerance_abs"),
      };
      const r = await authFetch(`${API}/api/finance/match-tolerances`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify(body),
      });
      if (r.ok) {
        setMsg(h.branch_id == null ? "Org defaults reverted to previous values" : "Branch override reverted to previous values");
        reload();
        reloadHistory();
      } else {
        const e = await r.json().catch(() => ({} as { error?: string }));
        setMsg(e.error || `Failed to revert (${r.status})`);
      }
    } catch (e: unknown) {
      setMsg(e instanceof Error ? e.message : "Network error");
    }
    setRestoringId(null);
  };

  const orgDraft = getDraft(null);
  const branchRecords = (tolData?.records || []).filter(r => r.branch_id != null);
  const overriddenIds = new Set(branchRecords.map(r => r.branch_id as number));
  const availableBranches = (branches || []).filter((b: any) => !overriddenIds.has(b.id));
  const [addBranchId, setAddBranchId] = useState<string>("");

  if (loading) return <p className="text-sm text-gray-400">Loading...</p>;
  if (error) return <p className="text-sm text-red-600">{error}</p>;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-semibold">Three-Way Match Tolerances</h2>
        <p className="text-xs text-gray-500 mt-1">Set acceptable variance between PO, GRN and invoice. Branch overrides take precedence over org-level defaults; if neither is set, system defaults apply.</p>
      </div>
      {msg && <div className="text-sm px-3 py-2 rounded bg-blue-50 text-blue-700 border border-blue-200">{msg}</div>}

      <div className="bg-white border rounded-lg p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="font-semibold text-sm">Org-Level Defaults</h3>
          <span className="text-xs text-gray-400">Applies when no branch override exists</span>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
          {TOL_FIELDS.map(f => (
            <div key={f.key as string}>
              <label className="text-xs text-gray-500">{f.label}</label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={(orgDraft as any)[f.key] ?? ""}
                onChange={e => updateField(null, f.key, e.target.value)}
                className="w-full border rounded px-2 py-1.5 text-sm"
              />
            </div>
          ))}
        </div>
        <div className="flex justify-end">
          <button
            onClick={() => save(null)}
            disabled={savingKey === keyFor(null)}
            className="px-4 py-1.5 text-sm bg-primary text-white rounded disabled:opacity-50"
          >
            {savingKey === keyFor(null) ? "Saving..." : "Save Org Defaults"}
          </button>
        </div>
      </div>

      <div className="bg-white border rounded-lg p-4 space-y-3">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <h3 className="font-semibold text-sm">Branch Overrides</h3>
          <div className="flex items-center gap-2">
            <SearchableCombobox
              options={availableBranches.map((b: any) => ({ value: String(b.id), label: b.branch_name || b.name }))}
              value={addBranchId}
              onChange={(v) => setAddBranchId(v)}
              placeholder="Add branch override..."
              searchPlaceholder="Search branches…"
              emptyText="No branches match."
              ariaLabel="Add branch override"
            />
            <button
              disabled={!addBranchId}
              onClick={() => {
                const id = parseInt(addBranchId);
                setDrafts({ ...drafts, [keyFor(id)]: blankFromDefaults(id) });
                setAddBranchId("");
              }}
              className="px-3 py-1 text-sm bg-gray-100 rounded disabled:opacity-50"
            >+ Add</button>
          </div>
        </div>

        {(() => {
          const rows: { branch_id: number; name: string }[] = [];
          for (const r of branchRecords) {
            const b = (branches || []).find((x: any) => x.id === r.branch_id);
            rows.push({ branch_id: r.branch_id as number, name: b?.branch_name || b?.name || `Branch #${r.branch_id}` });
          }
          for (const k of Object.keys(drafts)) {
            if (!k.startsWith("b-")) continue;
            const id = parseInt(k.slice(2));
            if (rows.find(x => x.branch_id === id)) continue;
            const b = (branches || []).find((x: any) => x.id === id);
            rows.push({ branch_id: id, name: b?.branch_name || b?.name || `Branch #${id}` });
          }
          if (rows.length === 0) {
            return <p className="text-sm text-gray-400">No branch overrides configured. All branches use org-level defaults.</p>;
          }
          return (
            <div className="overflow-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-xs text-gray-500 border-b">
                    <th className="text-left py-1.5 px-2">Branch</th>
                    {TOL_FIELDS.map(f => <th key={f.key as string} className="text-right py-1.5 px-2">{f.label}</th>)}
                    <th className="py-1.5 px-2"></th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(row => {
                    const d = getDraft(row.branch_id);
                    const k = keyFor(row.branch_id);
                    const isSaved = overriddenIds.has(row.branch_id);
                    return (
                      <tr key={row.branch_id} className="border-b">
                        <td className="py-1.5 px-2 font-medium">{row.name}{!isSaved && <span className="ml-2 text-xs text-amber-600">(unsaved)</span>}</td>
                        {TOL_FIELDS.map(f => (
                          <td key={f.key as string} className="py-1 px-1">
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={(d as any)[f.key] ?? ""}
                              onChange={e => updateField(row.branch_id, f.key, e.target.value)}
                              className="w-full border rounded px-2 py-1 text-sm text-right"
                            />
                          </td>
                        ))}
                        <td className="py-1 px-2 text-right whitespace-nowrap">
                          <button
                            onClick={() => save(row.branch_id)}
                            disabled={savingKey === k}
                            className="px-2 py-1 text-xs bg-primary text-white rounded disabled:opacity-50"
                          >Save</button>
                          {isSaved && (
                            <button
                              onClick={() => setRemoveConfirm(row.branch_id)}
                              disabled={savingKey === k}
                              className="ml-1 px-2 py-1 text-xs bg-gray-100 rounded disabled:opacity-50"
                              data-testid={`button-remove-override-${row.branch_id}`}
                            >Reset</button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          );
        })()}
      </div>

      {tolData?.effective && (
        <div className="bg-gray-50 border rounded-lg p-4">
          <div className="flex items-center justify-between mb-2 flex-wrap gap-2">
            <h3 className="font-semibold text-sm">Currently Effective (your branch)</h3>
            <span className={`inline-block px-2 py-0.5 rounded text-[11px] font-medium ${
              tolData.effective.source === "branch_override"
                ? "bg-blue-100 text-blue-700"
                : tolData.effective.source === "org_default"
                  ? "bg-purple-100 text-purple-700"
                  : "bg-gray-200 text-gray-700"
            }`}>
              {tolData.effective.source === "branch_override"
                ? "Branch override"
                : tolData.effective.source === "org_default"
                  ? "Org default"
                  : "System default"}
            </span>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-6 gap-3 text-sm">
            {TOL_FIELDS.map(f => (
              <div key={f.key as string}>
                <p className="text-xs text-gray-500">{f.label}</p>
                <p className="font-medium">{tolData.effective[f.key]}{f.suffix}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="bg-white border rounded-lg p-4 space-y-3">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <h3 className="font-semibold text-sm">Recent Changes</h3>
          <span className="text-xs text-gray-400">Audit trail of who changed tolerances and when</span>
        </div>
        <div className="flex flex-wrap items-end gap-2 border-b pb-3">
          <div>
            <label className="block text-xs text-gray-500" id="tolerance-history-branch-label">Branch</label>
            <SearchableCombobox
              options={[
                { value: "org", label: "Org default" },
                ...(branches || []).map((b: any) => ({ value: String(b.id), label: b.branch_name || b.name })),
              ]}
              value={historyFilter.branch}
              onChange={(v) => setHistoryFilter({ ...historyFilter, branch: v })}
              placeholder="All scopes"
              allLabel="All scopes"
              searchPlaceholder="Search branches…"
              emptyText="No branches match."
              ariaLabelledBy="tolerance-history-branch-label"
            />
          </div>
          <div>
            <label className="block text-xs text-gray-500">From</label>
            <input
              type="date"
              value={historyFilter.from}
              onChange={e => setHistoryFilter({ ...historyFilter, from: e.target.value })}
              className="border rounded px-2 py-1 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs text-gray-500">To</label>
            <input
              type="date"
              value={historyFilter.to}
              onChange={e => setHistoryFilter({ ...historyFilter, to: e.target.value })}
              className="border rounded px-2 py-1 text-sm"
            />
          </div>
          {(historyFilter.branch || historyFilter.from || historyFilter.to) && (
            <button
              onClick={() => setHistoryFilter({ branch: "", from: "", to: "" })}
              className="px-2 py-1 text-xs bg-gray-100 rounded"
            >Clear</button>
          )}
          <div className="ml-auto flex items-center gap-2">
            <button
              onClick={() => downloadHistory("csv")}
              disabled={exporting !== null}
              className="px-3 py-1.5 text-sm bg-primary text-white rounded disabled:opacity-50"
            >{exporting === "csv" ? "Preparing..." : "Download CSV"}</button>
            <button
              onClick={() => downloadHistory("xlsx")}
              disabled={exporting !== null}
              className="px-3 py-1.5 text-sm bg-primary text-white rounded disabled:opacity-50"
            >{exporting === "xlsx" ? "Preparing..." : "Download Excel"}</button>
          </div>
        </div>
        {(() => {
          const records = historyData?.records || [];
          if (records.length === 0) {
            return <p className="text-sm text-gray-400">No changes recorded for the selected filters.</p>;
          }
          const branchName = (id: number | null) => {
            if (id == null) return "Org default";
            const b = (branches || []).find((x: any) => x.id === id);
            return b?.branch_name || b?.name || `Branch #${id}`;
          };
          const fmt = (v: any, suffix: string) => v == null ? "—" : `${Number(v)}${suffix}`;
          const actionLabel = (a: string) => {
            if (a === "delete") return "Removed branch override";
            if (a === "create") return "Create";
            if (a === "update") return "Update";
            return a;
          };
          const diffParts = (h: ToleranceHistory) => {
            const parts: string[] = [];
            for (const f of TOL_FIELDS) {
              const prev = getPrevTol(h, f.key);
              const next = getNewTol(h, f.key);
              const same = prev != null && next != null && Number(prev) === Number(next);
              if (h.action === "create" || h.action === "delete" || !same) {
                parts.push(`${f.label}: ${fmt(prev, f.suffix)} → ${fmt(next, f.suffix)}`);
              }
            }
            return parts;
          };
          return (
            <div className="overflow-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-xs text-gray-500 border-b">
                    <th className="text-left py-1.5 px-2">When</th>
                    <th className="text-left py-1.5 px-2">Who</th>
                    <th className="text-left py-1.5 px-2">Scope</th>
                    <th className="text-left py-1.5 px-2">Action</th>
                    <th className="text-left py-1.5 px-2">Changes (before → after)</th>
                    <th className="text-left py-1.5 px-2"></th>
                  </tr>
                </thead>
                <tbody>
                  {records.map(h => {
                    const parts = diffParts(h);
                    const canRestore = h.action === "delete" && h.branch_id != null;
                    const alreadyExists = canRestore && overriddenIds.has(h.branch_id as number);
                    const canRevert = h.action === "update";
                    const currentForScope: Tolerance | undefined = canRevert
                      ? (tolData?.records || []).find(r => r.branch_id === h.branch_id)
                      : undefined;
                    const matchesPrev = canRevert && currentForScope != null && TOL_FIELDS.every(f => {
                      const fieldKey = f.key as ToleranceFieldKey;
                      const prev = prevValueFor(h, fieldKey);
                      const cur = currentForScope[fieldKey];
                      const pn = prev == null ? null : Number(prev);
                      const cn = cur === "" || cur == null ? null : Number(cur);
                      return pn === cn;
                    });
                    const scopeMissing = canRevert && currentForScope == null;
                    return (
                      <tr key={h.id} className="border-b align-top">
                        <td className="py-1.5 px-2 whitespace-nowrap">{new Date(h.changed_at).toLocaleString()}</td>
                        <td className="py-1.5 px-2">{h.changed_by_name || (h.changed_by ? `User #${h.changed_by}` : "System")}</td>
                        <td className="py-1.5 px-2">{branchName(h.branch_id)}</td>
                        <td className="py-1.5 px-2">{actionLabel(h.action)}</td>
                        <td className="py-1.5 px-2 text-xs text-gray-700">
                          {parts.length === 0 ? <span className="text-gray-400">No value changes</span> : (
                            <ul className="space-y-0.5">{parts.map((p, i) => <li key={i}>{p}</li>)}</ul>
                          )}
                        </td>
                        <td className="py-1.5 px-2 whitespace-nowrap">
                          {canRestore && (
                            <button
                              onClick={() => setRestoreConfirm(h)}
                              disabled={restoringId === h.id || alreadyExists}
                              title={alreadyExists ? "An override already exists for this branch" : "Re-create the branch override using these previous values"}
                              className="px-2 py-1 text-xs border border-primary text-primary rounded hover:bg-primary hover:text-white disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-primary"
                              data-testid={`button-restore-override-${h.id}`}
                            >{restoringId === h.id ? "Restoring..." : "Restore"}</button>
                          )}
                          {canRevert && (
                            <button
                              onClick={() => revertFromHistory(h)}
                              disabled={restoringId === h.id || matchesPrev || scopeMissing}
                              title={
                                scopeMissing
                                  ? "This scope no longer exists; nothing to revert"
                                  : matchesPrev
                                    ? "Current values already match these previous values"
                                    : "Re-save the previous values from this row"
                              }
                              className="px-2 py-1 text-xs border border-primary text-primary rounded hover:bg-primary hover:text-white disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-primary"
                            >{restoringId === h.id ? "Reverting..." : "Revert"}</button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          );
        })()}
      </div>

      <AlertDialog
        open={removeConfirm !== null}
        onOpenChange={(open) => {
          if (!open && savingKey == null) setRemoveConfirm(null);
        }}
      >
        <AlertDialogContent data-testid="dialog-confirm-remove-override">
          <AlertDialogHeader>
            <AlertDialogTitle>Remove branch override?</AlertDialogTitle>
            <AlertDialogDescription>
              {removeConfirm !== null && (
                <>
                  This removes the override for{" "}
                  <span className="font-medium">{resolveBranchName(removeConfirm)}</span>.
                  The branch will fall back to the org-level default.
                </>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              disabled={savingKey != null}
              data-testid="button-cancel-remove-override"
            >
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                if (removeConfirm == null) return;
                const branchId = removeConfirm;
                setRemoveConfirm(null);
                remove(branchId);
              }}
              disabled={savingKey != null}
              data-testid="button-confirm-remove-override"
            >
              Remove override
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={restoreConfirm !== null}
        onOpenChange={(open) => {
          if (!open && restoringId == null) setRestoreConfirm(null);
        }}
      >
        <AlertDialogContent data-testid="dialog-confirm-restore-override">
          <AlertDialogHeader>
            <AlertDialogTitle>Restore branch override?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-3">
                {restoreConfirm && (
                  <>
                    <p>
                      Re-creates the override for{" "}
                      <span className="font-medium">
                        {resolveBranchName(restoreConfirm.branch_id)}
                      </span>
                      . Removed by{" "}
                      <span className="font-medium">
                        {restoreConfirm.changed_by_name ||
                          (restoreConfirm.changed_by
                            ? `User #${restoreConfirm.changed_by}`
                            : "System")}
                      </span>{" "}
                      on {new Date(restoreConfirm.changed_at).toLocaleString()}.
                    </p>
                    <div>
                      <p className="text-xs font-medium text-gray-700 mb-1">
                        Values to restore
                      </p>
                      <ul
                        className="text-xs text-gray-600 space-y-0.5"
                        data-testid="list-restore-override-values"
                      >
                        {TOL_FIELDS.map((f) => {
                          const v = getPrevTol(restoreConfirm, f.key);
                          const display = v == null ? "—" : `${Number(v)}${f.suffix}`;
                          return (
                            <li
                              key={f.key as string}
                              className="flex items-baseline justify-between gap-x-4"
                            >
                              <span>{f.label}</span>
                              <span className="font-mono text-gray-800">
                                {display}
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  </>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              disabled={restoringId != null}
              data-testid="button-cancel-restore-override"
            >
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                if (!restoreConfirm) return;
                const h = restoreConfirm;
                setRestoreConfirm(null);
                restoreFromHistory(h);
              }}
              disabled={restoringId != null}
              data-testid="button-confirm-restore-override"
            >
              Restore override
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
