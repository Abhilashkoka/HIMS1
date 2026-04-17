import { authFetch } from "@/lib/authFetch";
import { useState, useEffect, useCallback, useRef } from "react";

const API = import.meta.env.VITE_API_URL || "";
const token = () => localStorage.getItem("hims_access_token") || "";
const authHeaders = () => {
  const t = token();
  return { Authorization: t ? `Bearer ${t}` : "", "Content-Type": "application/json" };
};

let _refreshPromise: Promise<boolean> | null = null;
async function tryRefreshToken(): Promise<boolean> {
  if (_refreshPromise) return _refreshPromise;
  _refreshPromise = (async () => {
    const rt = localStorage.getItem("hims_refresh_token");
    if (!rt) return false;
    try {
      const apiBase = import.meta.env.VITE_API_URL || "/api";
      const r = await authFetch(`${apiBase}/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: rt }),
      });
      if (!r.ok) return false;
      const data = await r.json();
      localStorage.setItem("hims_access_token", data.accessToken);
      localStorage.setItem("hims_refresh_token", data.refreshToken);
      return true;
    } catch { return false; }
    finally { _refreshPromise = null; }
  })();
  return _refreshPromise;
}

async function apiFetch(url: string, opts?: RequestInit) {
  const t = token();
  if (!t) throw new Error("Not authenticated");
  const r = await authFetch(url, { ...opts, headers: { ...authHeaders(), ...(opts?.headers || {}) } });
  if (r.status === 401) {
    const refreshed = await tryRefreshToken();
    if (refreshed) {
      const retry = await authFetch(url, { ...opts, headers: { ...authHeaders(), ...(opts?.headers || {}) } });
      if (retry.status === 401) throw new Error("Unauthorized");
      return retry;
    }
    throw new Error("Unauthorized");
  }
  return r;
}

const PARTNER_TYPES: Record<string, string> = {
  hospital: "Hospital", clinic: "Clinic", diagnostic_centre: "Diagnostic Centre",
  corporate: "Corporate", international_coordinator: "Intl. Coordinator",
  wellness_centre: "Wellness Centre", ngo: "NGO", insurance_aggregator: "Insurance Aggregator",
  patient: "Patient", doctor_gp: "Doctor / GP"
};

const HEALTH_BANDS: Record<string, { label: string; color: string }> = {
  champion: { label: "Champion", color: "bg-green-100 text-green-700" },
  active: { label: "Active", color: "bg-blue-100 text-blue-700" },
  at_risk: { label: "At Risk", color: "bg-amber-100 text-amber-700" },
  dormant: { label: "Dormant", color: "bg-red-100 text-red-700" }
};

function healthBand(score: number) {
  if (score >= 80) return "champion";
  if (score >= 60) return "active";
  if (score >= 40) return "at_risk";
  return "dormant";
}

function formatINR(n: number | string) {
  return `Rs. ${Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
}

export default function ReferralManagement() {
  const [tab, setTab] = useState("dashboard");
  const tabs = [
    { id: "dashboard", label: "Dashboard" },
    { id: "partners", label: "Partners" },
    { id: "incoming", label: "Incoming" },
    { id: "outgoing", label: "Outgoing" },
    { id: "incentives", label: "Incentives" },
    { id: "payments", label: "Payments" },
    { id: "analytics", label: "Analytics" },
    { id: "compliance", label: "Compliance" },
  ];

  return (
    <div className="p-6 space-y-6 max-w-[1400px] mx-auto">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">Referral Management</h1>
        <p className="text-sm text-gray-500 mt-1">Partner network, referral tracking, incentives, and AI-powered analytics</p>
      </div>
      <div className="flex gap-1 border-b overflow-x-auto">
        {tabs.map(t => (
          <button key={t.id} onClick={() => setTab(t.id)}
            className={`px-4 py-2 text-sm font-medium whitespace-nowrap border-b-2 -mb-px transition-colors ${
              tab === t.id ? "border-blue-600 text-blue-600" : "border-transparent text-gray-500 hover:text-gray-700"
            }`}>{t.label}</button>
        ))}
      </div>
      {tab === "dashboard" && <DashboardTab key="dash" />}
      {tab === "partners" && <PartnersTab key="partners" />}
      {tab === "incoming" && <TransactionsTab key="incoming" direction="incoming" />}
      {tab === "outgoing" && <TransactionsTab key="outgoing" direction="outgoing" />}
      {tab === "incentives" && <IncentivesTab key="incentives" />}
      {tab === "payments" && <PaymentsTab key="payments" />}
      {tab === "analytics" && <AnalyticsTab key="analytics" />}
      {tab === "compliance" && <ComplianceTab key="compliance" />}
    </div>
  );
}

function DashboardTab() {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const mountRef = useRef(0);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const r = await apiFetch(`${API}/api/referral/analytics/dashboard`);
      if (r.ok) setData(await r.json());
      else setError("Failed to load dashboard data");
    } catch (e: any) { setError(e.message || "Failed to load"); } finally { setLoading(false); }
  }, []);

  useEffect(() => {
    mountRef.current++;
    load();
  }, [load]);

  if (loading) return <div className="text-sm text-gray-500 py-8 text-center">Loading dashboard...</div>;
  if (error || !data) return (
    <div className="text-center py-8">
      <div className="text-sm text-red-500 mb-2">{error || "Failed to load dashboard"}</div>
      <button onClick={load} className="text-sm text-blue-600 hover:underline">Retry</button>
    </div>
  );

  const s = data.stats || {};
  const hd = data.health_distribution || {};

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-5 gap-4">
        {[
          { label: "This Month Referrals", value: s.this_month_total || 0, sub: `${s.this_month_incoming || 0} in / ${s.this_month_outgoing || 0} out` },
          { label: "Revenue Generated", value: formatINR(s.this_month_revenue), sub: "This month" },
          { label: "Incentives Paid", value: formatINR(s.this_month_incentive_paid), sub: "This month" },
          { label: "Pending Incentives", value: formatINR(s.total_pending_incentive), sub: `${data.pending_payments?.count || 0} batches` },
          { label: "Pending Arrivals", value: s.pending_arrivals || 0, sub: `Avg no-show risk: ${Number(s.avg_noshow_risk || 0).toFixed(0)}%` },
        ].map((c, i) => (
          <div key={i} className="border rounded-lg p-4 bg-white">
            <div className="text-xs text-gray-500 uppercase tracking-wide">{c.label}</div>
            <div className="text-2xl font-bold text-gray-900 mt-1">{c.value}</div>
            <div className="text-xs text-gray-400 mt-1">{c.sub}</div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-6">
        <div className="border rounded-lg p-4 bg-white">
          <h3 className="font-semibold text-gray-900 mb-3">Partner Health Distribution</h3>
          <div className="grid grid-cols-4 gap-3">
            {Object.entries(HEALTH_BANDS).map(([key, cfg]) => (
              <div key={key} className={`rounded-lg p-3 text-center ${cfg.color}`}>
                <div className="text-2xl font-bold">{hd[key] || 0}</div>
                <div className="text-xs font-medium mt-1">{cfg.label}</div>
              </div>
            ))}
          </div>
        </div>

        <div className="border rounded-lg p-4 bg-white">
          <h3 className="font-semibold text-gray-900 mb-3">Compliance Alerts</h3>
          <div className="space-y-2 max-h-48 overflow-y-auto">
            {(data.compliance_alerts || []).length === 0 && <div className="text-xs text-gray-400">No alerts</div>}
            {(data.compliance_alerts || []).map((a: any, i: number) => (
              <div key={i} className={`text-xs px-3 py-2 rounded ${a.severity === 'critical' ? 'bg-red-50 text-red-700 border border-red-200' : 'bg-amber-50 text-amber-700 border border-amber-200'}`}>
                <span className="font-medium">[{a.severity?.toUpperCase()}]</span> {a.event_description}
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-6">
        <div className="border rounded-lg p-4 bg-white">
          <h3 className="font-semibold text-gray-900 mb-3">Top Partners This Month</h3>
          <table className="w-full text-sm">
            <thead><tr className="border-b"><th className="text-left py-1 text-gray-500 font-medium">Partner</th><th className="text-left py-1 text-gray-500 font-medium">Type</th><th className="text-right py-1 text-gray-500 font-medium">Referrals</th><th className="text-right py-1 text-gray-500 font-medium">Revenue</th><th className="text-right py-1 text-gray-500 font-medium">Score</th></tr></thead>
            <tbody>
              {(data.top_partners || []).map((p: any) => {
                const band = healthBand(p.partner_health_score);
                return (
                  <tr key={p.id} className="border-b last:border-b-0">
                    <td className="py-2 font-medium">{p.partner_name}</td>
                    <td className="py-2 text-gray-500">{PARTNER_TYPES[p.partner_type] || p.partner_type}</td>
                    <td className="py-2 text-right">{p.referrals_this_month}</td>
                    <td className="py-2 text-right">{formatINR(p.revenue_this_month)}</td>
                    <td className="py-2 text-right"><span className={`px-2 py-0.5 rounded text-xs font-medium ${HEALTH_BANDS[band]?.color}`}>{Number(p.partner_health_score).toFixed(0)}</span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="border rounded-lg p-4 bg-white">
          <h3 className="font-semibold text-gray-900 mb-3">Monthly Trend (6 months)</h3>
          <table className="w-full text-sm">
            <thead><tr className="border-b"><th className="text-left py-1 text-gray-500 font-medium">Month</th><th className="text-right py-1 text-gray-500 font-medium">Incoming</th><th className="text-right py-1 text-gray-500 font-medium">Outgoing</th><th className="text-right py-1 text-gray-500 font-medium">Revenue</th></tr></thead>
            <tbody>
              {(data.monthly_trend || []).map((m: any, i: number) => (
                <tr key={i} className="border-b last:border-b-0">
                  <td className="py-2">{new Date(m.month).toLocaleDateString("en-IN", { month: "short", year: "numeric" })}</td>
                  <td className="py-2 text-right">{m.incoming}</td>
                  <td className="py-2 text-right">{m.outgoing}</td>
                  <td className="py-2 text-right">{formatINR(m.revenue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {Number(s.unreviewed_anomalies) > 0 && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-4">
          <div className="text-sm font-medium text-red-700">{s.unreviewed_anomalies} unreviewed anomaly flag(s) require attention</div>
          <div className="text-xs text-red-600 mt-1">Review flagged transactions in the Incentives tab before approving payments.</div>
        </div>
      )}
    </div>
  );
}

function PartnersTab() {
  const [partners, setPartners] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [healthFilter, setHealthFilter] = useState("");
  const [page, setPage] = useState(1);
  const [showAdd, setShowAdd] = useState(false);
  const [detail, setDetail] = useState<any>(null);
  const [form, setForm] = useState<any>({ partner_name: "", partner_type: "clinic", contact_person: "", phone: "", email: "", city: "", state: "Andhra Pradesh", pan_number: "", is_rmp: false });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ page: String(page), limit: "15" });
      if (search) qs.set("search", search);
      if (typeFilter) qs.set("type", typeFilter);
      if (healthFilter) qs.set("health_band", healthFilter);
      const r = await apiFetch(`${API}/api/referral/partners?${qs}`);
      if (r.ok) { const d = await r.json(); setPartners(d.partners || []); setTotal(d.total || 0); }
    } catch (e) { console.error("Partners load error:", e); } finally { setLoading(false); }
  }, [search, typeFilter, healthFilter, page]);

  useEffect(() => { load(); }, [load]);

  const createPartner = async () => {
    try {
      const r = await apiFetch(`${API}/api/referral/partners`, { method: "POST", body: JSON.stringify(form) });
      if (r.ok) { setShowAdd(false); setForm({ partner_name: "", partner_type: "clinic", contact_person: "", phone: "", email: "", city: "", state: "Andhra Pradesh", pan_number: "", is_rmp: false }); load(); }
    } catch (e) { console.error("Create partner error:", e); }
  };

  const loadDetail = async (id: number) => {
    try {
      const r = await apiFetch(`${API}/api/referral/partners/${id}`);
      if (r.ok) setDetail(await r.json());
    } catch (e) { console.error("Partner detail error:", e); }
  };

  if (detail) {
    const p = detail.partner;
    const band = healthBand(p.partner_health_score);
    return (
      <div className="space-y-4">
        <button onClick={() => setDetail(null)} className="text-sm text-blue-600 hover:underline">Back to Partners</button>
        <div className="border rounded-lg p-6 bg-white">
          <div className="flex items-start justify-between">
            <div>
              <h2 className="text-xl font-bold text-gray-900">{p.partner_name}</h2>
              <div className="flex items-center gap-3 mt-2">
                <span className="text-sm text-gray-500">{p.partner_code}</span>
                <span className="px-2 py-0.5 bg-gray-100 rounded text-xs">{PARTNER_TYPES[p.partner_type] || p.partner_type}</span>
                {p.is_rmp && <span className="px-2 py-0.5 bg-red-100 text-red-700 rounded text-xs font-medium">RMP - Incentives Blocked</span>}
                <span className={`px-2 py-0.5 rounded text-xs font-medium ${HEALTH_BANDS[band]?.color}`}>{HEALTH_BANDS[band]?.label} ({Number(p.partner_health_score).toFixed(0)})</span>
              </div>
            </div>
            <div className="text-right">
              <div className="text-xs text-gray-500">{p.kyc_verified ? "KYC Verified" : "KYC Pending"} | {p.agreement_signed ? "Agreement Signed" : "No Agreement"}</div>
            </div>
          </div>

          <div className="grid grid-cols-4 gap-4 mt-4">
            <div><div className="text-xs text-gray-500">Contact</div><div className="text-sm">{p.contact_person}</div></div>
            <div><div className="text-xs text-gray-500">Phone</div><div className="text-sm">{p.phone}</div></div>
            <div><div className="text-xs text-gray-500">Email</div><div className="text-sm">{p.email || "--"}</div></div>
            <div><div className="text-xs text-gray-500">City</div><div className="text-sm">{p.city}, {p.state}</div></div>
          </div>

          <div className="grid grid-cols-4 gap-4 mt-4 pt-4 border-t">
            <div><div className="text-xs text-gray-500">Total Incoming</div><div className="text-lg font-bold">{detail.total_incoming}</div></div>
            <div><div className="text-xs text-gray-500">Total Outgoing</div><div className="text-lg font-bold">{detail.total_outgoing}</div></div>
            <div><div className="text-xs text-gray-500">Total Paid</div><div className="text-lg font-bold text-green-600">{formatINR(detail.total_paid)}</div></div>
            <div><div className="text-xs text-gray-500">Pending Amount</div><div className="text-lg font-bold text-amber-600">{formatINR(detail.pending_amount)}</div></div>
          </div>
        </div>

        {detail.monthly_trend?.length > 0 && (
          <div className="border rounded-lg p-4 bg-white">
            <h3 className="font-semibold text-gray-900 mb-3">Monthly Trend</h3>
            <table className="w-full text-sm">
              <thead><tr className="border-b"><th className="text-left py-1 text-gray-500">Month</th><th className="text-right py-1 text-gray-500">Referrals</th><th className="text-right py-1 text-gray-500">Revenue</th></tr></thead>
              <tbody>
                {detail.monthly_trend.map((m: any, i: number) => (
                  <tr key={i} className="border-b last:border-b-0">
                    <td className="py-2">{new Date(m.month).toLocaleDateString("en-IN", { month: "short", year: "numeric" })}</td>
                    <td className="py-2 text-right">{m.count}</td>
                    <td className="py-2 text-right">{formatINR(m.revenue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {detail.health_scores?.length > 0 && (
          <div className="border rounded-lg p-4 bg-white">
            <h3 className="font-semibold text-gray-900 mb-3">Health Score History</h3>
            <div className="grid grid-cols-3 gap-4">
              {detail.health_scores.map((hs: any, i: number) => (
                <div key={i} className="border rounded p-3">
                  <div className="text-xs text-gray-500">{hs.score_month ? new Date(hs.score_month).toLocaleDateString("en-IN", { month: "short", year: "numeric" }) : "--"}</div>
                  <div className="text-lg font-bold mt-1">{Number(hs.overall_score).toFixed(1)}</div>
                  <div className="grid grid-cols-5 gap-1 mt-2 text-xs text-center">
                    <div><div className="text-gray-400">Vol</div><div>{Number(hs.volume_score).toFixed(0)}</div></div>
                    <div><div className="text-gray-400">Qty</div><div>{Number(hs.quality_score).toFixed(0)}</div></div>
                    <div><div className="text-gray-400">Rev</div><div>{Number(hs.revenue_score).toFixed(0)}</div></div>
                    <div><div className="text-gray-400">Rel</div><div>{Number(hs.relationship_score).toFixed(0)}</div></div>
                    <div><div className="text-gray-400">Eng</div><div>{Number(hs.engagement_score).toFixed(0)}</div></div>
                  </div>
                  {hs.ai_insights && <div className="text-xs text-gray-600 mt-2 italic">{hs.ai_insights}</div>}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex gap-2 items-center">
          <input type="text" placeholder="Search partners..." value={search} onChange={e => { setSearch(e.target.value); setPage(1); }}
            className="border rounded px-3 py-2 text-sm w-64" />
          <select value={typeFilter} onChange={e => { setTypeFilter(e.target.value); setPage(1); }} className="border rounded px-3 py-2 text-sm">
            <option value="">All Types</option>
            {Object.entries(PARTNER_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <select value={healthFilter} onChange={e => { setHealthFilter(e.target.value); setPage(1); }} className="border rounded px-3 py-2 text-sm">
            <option value="">All Health</option>
            {Object.entries(HEALTH_BANDS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </select>
        </div>
        <div className="flex gap-2 items-center">
          <span className="text-xs text-gray-500">{total} partners</span>
          <button onClick={() => setShowAdd(true)} className="bg-blue-600 text-white px-4 py-2 text-sm rounded hover:bg-blue-700">Add Partner</button>
        </div>
      </div>

      {showAdd && (
        <div className="border rounded-lg p-4 bg-white space-y-3">
          <h3 className="font-semibold text-gray-900">Register New Partner</h3>
          <div className="grid grid-cols-4 gap-3">
            <input placeholder="Partner Name *" value={form.partner_name} onChange={e => setForm({ ...form, partner_name: e.target.value })} className="border rounded px-3 py-2 text-sm" />
            <select value={form.partner_type} onChange={e => setForm({ ...form, partner_type: e.target.value })} className="border rounded px-3 py-2 text-sm">
              {Object.entries(PARTNER_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            <input placeholder="Contact Person" value={form.contact_person} onChange={e => setForm({ ...form, contact_person: e.target.value })} className="border rounded px-3 py-2 text-sm" />
            <input placeholder="Phone *" value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} className="border rounded px-3 py-2 text-sm" />
          </div>
          <div className="grid grid-cols-4 gap-3">
            <input placeholder="Email" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} className="border rounded px-3 py-2 text-sm" />
            <input placeholder="City" value={form.city} onChange={e => setForm({ ...form, city: e.target.value })} className="border rounded px-3 py-2 text-sm" />
            <input placeholder="State" value={form.state} onChange={e => setForm({ ...form, state: e.target.value })} className="border rounded px-3 py-2 text-sm" />
            <input placeholder="PAN Number" value={form.pan_number} onChange={e => setForm({ ...form, pan_number: e.target.value })} className="border rounded px-3 py-2 text-sm" />
          </div>
          <div className="flex items-center gap-4">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={form.is_rmp} onChange={e => setForm({ ...form, is_rmp: e.target.checked })} />
              <span>Registered Medical Practitioner (RMP)</span>
            </label>
            {form.is_rmp && <span className="text-xs text-red-600 font-medium">Incentive payments will be permanently blocked per NMC regulations</span>}
          </div>
          <div className="flex gap-2">
            <button onClick={createPartner} disabled={!form.partner_name || !form.phone} className="bg-green-600 text-white px-4 py-2 text-sm rounded hover:bg-green-700 disabled:opacity-50">Create Partner</button>
            <button onClick={() => setShowAdd(false)} className="border px-4 py-2 text-sm rounded hover:bg-gray-50">Cancel</button>
          </div>
        </div>
      )}

      {loading ? <div className="text-sm text-gray-500 py-8 text-center">Loading...</div> : (
        <div className="border rounded overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 border-b">
              <tr>
                <th className="text-left px-4 py-2 font-medium text-gray-600">Partner</th>
                <th className="text-left px-4 py-2 font-medium text-gray-600">Type</th>
                <th className="text-left px-4 py-2 font-medium text-gray-600">City</th>
                <th className="text-left px-4 py-2 font-medium text-gray-600">Contact</th>
                <th className="text-center px-4 py-2 font-medium text-gray-600">This Month</th>
                <th className="text-right px-4 py-2 font-medium text-gray-600">Revenue</th>
                <th className="text-center px-4 py-2 font-medium text-gray-600">Health</th>
                <th className="text-center px-4 py-2 font-medium text-gray-600">KYC</th>
                <th className="text-left px-4 py-2 font-medium text-gray-600">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {partners.map(p => {
                const band = healthBand(p.partner_health_score);
                return (
                  <tr key={p.id} className="hover:bg-gray-50">
                    <td className="px-4 py-3">
                      <div className="font-medium">{p.partner_name}</div>
                      <div className="text-xs text-gray-400">{p.partner_code}</div>
                    </td>
                    <td className="px-4 py-3">
                      <span className="text-xs">{PARTNER_TYPES[p.partner_type] || p.partner_type}</span>
                      {p.is_rmp && <span className="ml-1 px-1.5 py-0.5 bg-red-100 text-red-600 rounded text-xs">RMP</span>}
                    </td>
                    <td className="px-4 py-3 text-gray-500">{p.city}</td>
                    <td className="px-4 py-3 text-gray-500 text-xs">{p.contact_person}<br />{p.phone}</td>
                    <td className="px-4 py-3 text-center font-medium">{p.this_month_referrals || 0}</td>
                    <td className="px-4 py-3 text-right text-xs">{formatINR(p.this_month_revenue)}</td>
                    <td className="px-4 py-3 text-center"><span className={`px-2 py-0.5 rounded text-xs font-medium ${HEALTH_BANDS[band]?.color}`}>{Number(p.partner_health_score).toFixed(0)}</span></td>
                    <td className="px-4 py-3 text-center">{p.kyc_verified ? <span className="text-green-600 text-xs">Verified</span> : <span className="text-amber-600 text-xs">Pending</span>}</td>
                    <td className="px-4 py-3"><button onClick={() => loadDetail(p.id)} className="text-xs text-blue-600 hover:underline">View</button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {total > 15 && (
        <div className="flex justify-center gap-2">
          <button onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page <= 1} className="border px-3 py-1 text-sm rounded disabled:opacity-50">Prev</button>
          <span className="text-sm text-gray-500 py-1">Page {page} of {Math.ceil(total / 15)}</span>
          <button onClick={() => setPage(p => p + 1)} disabled={page >= Math.ceil(total / 15)} className="border px-3 py-1 text-sm rounded disabled:opacity-50">Next</button>
        </div>
      )}
    </div>
  );
}

function TransactionsTab({ direction }: { direction: string }) {
  const [txns, setTxns] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [msg, setMsg] = useState<{ type: string; text: string } | null>(null);
  const [form, setForm] = useState<any>({
    partner_id: "", patient_id: "", visit_id: "", referral_reason: "", clinical_summary: "",
    urgency: "routine", specialty_needed: "", referred_to_doctor_name: "", referred_to_hospital_name: "", referred_to_department: ""
  });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ direction, page: String(page), limit: "20" });
      if (search) qs.set("search", search);
      const r = await apiFetch(`${API}/api/referral/transactions?${qs}`);
      if (r.ok) { const d = await r.json(); setTxns(d.transactions); setTotal(d.total); }
    } catch {} finally { setLoading(false); }
  }, [direction, page, search]);

  useEffect(() => { load(); }, [load]);

  const create = async () => {
    try {
      const url = direction === "incoming" ? `${API}/api/referral/incoming` : `${API}/api/referral/outgoing`;
      const r = await apiFetch(url, { method: "POST", body: JSON.stringify(form) });
      if (r.ok) {
        setShowCreate(false);
        setMsg({ type: "success", text: `${direction === "incoming" ? "Incoming" : "Outgoing"} referral created successfully` });
        setTimeout(() => setMsg(null), 4000);
        load();
      }
    } catch {}
  };

  const markArrived = async (id: number) => {
    try {
      await apiFetch(`${API}/api/referral/transactions/${id}/patient-arrived`, { method: "PUT" });
      load();
    } catch {}
  };

  const urgencyColor = (u: string) => u === "emergency" ? "bg-red-100 text-red-700" : u === "urgent" ? "bg-amber-100 text-amber-700" : "bg-green-100 text-green-700";
  const statusColor = (s: string) => {
    const m: Record<string, string> = { pending: "bg-gray-100 text-gray-600", calculated: "bg-blue-100 text-blue-700", approved: "bg-cyan-100 text-cyan-700", paid: "bg-green-100 text-green-700", on_hold: "bg-amber-100 text-amber-700", blocked_rmp: "bg-red-100 text-red-700", disputed: "bg-purple-100 text-purple-700" };
    return m[s] || "bg-gray-100 text-gray-600";
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex gap-2 items-center">
          <input type="text" placeholder="Search referrals..." value={search} onChange={e => { setSearch(e.target.value); setPage(1); }}
            className="border rounded px-3 py-2 text-sm w-64" />
          <span className="text-xs text-gray-500">{total} {direction} referrals</span>
        </div>
        <button onClick={() => setShowCreate(true)} className="bg-blue-600 text-white px-4 py-2 text-sm rounded hover:bg-blue-700">
          New {direction === "incoming" ? "Incoming" : "Outgoing"} Referral
        </button>
      </div>

      {msg && <div className={`text-sm px-4 py-2 rounded ${msg.type === "success" ? "bg-green-50 text-green-700 border border-green-200" : "bg-red-50 text-red-700 border border-red-200"}`}>{msg.text}</div>}

      {showCreate && (
        <div className="border rounded-lg p-4 bg-white space-y-3">
          <h3 className="font-semibold text-gray-900">New {direction === "incoming" ? "Incoming" : "Outgoing"} Referral</h3>
          <div className="grid grid-cols-4 gap-3">
            <input type="number" placeholder={direction === "incoming" ? "Referring Partner ID" : "To Partner ID"} value={form.partner_id} onChange={e => setForm({ ...form, partner_id: e.target.value })} className="border rounded px-3 py-2 text-sm" />
            <input type="number" placeholder="Patient ID" value={form.patient_id} onChange={e => setForm({ ...form, patient_id: e.target.value })} className="border rounded px-3 py-2 text-sm" />
            <input type="number" placeholder="Visit ID (optional)" value={form.visit_id} onChange={e => setForm({ ...form, visit_id: e.target.value })} className="border rounded px-3 py-2 text-sm" />
            <select value={form.urgency} onChange={e => setForm({ ...form, urgency: e.target.value })} className="border rounded px-3 py-2 text-sm">
              <option value="routine">Routine</option>
              <option value="urgent">Urgent</option>
              <option value="emergency">Emergency</option>
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <input placeholder="Specialty Needed" value={form.specialty_needed} onChange={e => setForm({ ...form, specialty_needed: e.target.value })} className="border rounded px-3 py-2 text-sm" />
            <input placeholder="Referral Reason" value={form.referral_reason} onChange={e => setForm({ ...form, referral_reason: e.target.value })} className="border rounded px-3 py-2 text-sm" />
          </div>
          {direction === "outgoing" && (
            <div className="grid grid-cols-3 gap-3">
              <input placeholder="To Doctor Name" value={form.referred_to_doctor_name} onChange={e => setForm({ ...form, referred_to_doctor_name: e.target.value })} className="border rounded px-3 py-2 text-sm" />
              <input placeholder="To Hospital Name" value={form.referred_to_hospital_name} onChange={e => setForm({ ...form, referred_to_hospital_name: e.target.value })} className="border rounded px-3 py-2 text-sm" />
              <input placeholder="To Department" value={form.referred_to_department} onChange={e => setForm({ ...form, referred_to_department: e.target.value })} className="border rounded px-3 py-2 text-sm" />
            </div>
          )}
          <textarea placeholder="Clinical Summary" value={form.clinical_summary} onChange={e => setForm({ ...form, clinical_summary: e.target.value })} rows={2} className="border rounded px-3 py-2 text-sm w-full" />
          <div className="flex gap-2">
            <button onClick={create} disabled={!form.patient_id || !form.referral_reason} className="bg-green-600 text-white px-4 py-2 text-sm rounded hover:bg-green-700 disabled:opacity-50">Create Referral</button>
            <button onClick={() => setShowCreate(false)} className="border px-4 py-2 text-sm rounded hover:bg-gray-50">Cancel</button>
          </div>
        </div>
      )}

      {loading ? <div className="text-sm text-gray-500 py-8 text-center">Loading...</div> : txns.length === 0 ? <div className="text-sm text-gray-500 py-8 text-center bg-gray-50 rounded border">No {direction} referrals found</div> : (
        <div className="border rounded overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 border-b">
              <tr>
                <th className="text-left px-3 py-2 font-medium text-gray-600">Ref #</th>
                <th className="text-left px-3 py-2 font-medium text-gray-600">Patient</th>
                <th className="text-left px-3 py-2 font-medium text-gray-600">{direction === "incoming" ? "From Partner" : "To"}</th>
                <th className="text-left px-3 py-2 font-medium text-gray-600">Specialty</th>
                <th className="text-center px-3 py-2 font-medium text-gray-600">Urgency</th>
                <th className="text-center px-3 py-2 font-medium text-gray-600">Status</th>
                <th className="text-right px-3 py-2 font-medium text-gray-600">Bill</th>
                <th className="text-right px-3 py-2 font-medium text-gray-600">Incentive</th>
                <th className="text-center px-3 py-2 font-medium text-gray-600">Arrived</th>
                <th className="text-left px-3 py-2 font-medium text-gray-600">Date</th>
                {direction === "incoming" && <th className="text-left px-3 py-2 font-medium text-gray-600">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y">
              {txns.map(t => (
                <tr key={t.id} className="hover:bg-gray-50">
                  <td className="px-3 py-2 font-mono text-xs">{t.referral_number?.split('/').slice(-1)[0]}</td>
                  <td className="px-3 py-2">{t.patient_first_name} {t.patient_last_name}</td>
                  <td className="px-3 py-2 text-xs">{direction === "incoming" ? t.referred_by_name : (t.referred_to_name || t.referred_to_hospital_name || "--")}</td>
                  <td className="px-3 py-2 text-xs text-gray-500">{t.specialty_needed || "--"}</td>
                  <td className="px-3 py-2 text-center"><span className={`px-2 py-0.5 rounded text-xs font-medium ${urgencyColor(t.urgency)}`}>{t.urgency}</span></td>
                  <td className="px-3 py-2 text-center"><span className={`px-2 py-0.5 rounded text-xs font-medium ${statusColor(t.incentive_status)}`}>{t.incentive_status?.replace(/_/g, " ")}</span></td>
                  <td className="px-3 py-2 text-right text-xs">{Number(t.net_bill_amount) > 0 ? formatINR(t.net_bill_amount) : "--"}</td>
                  <td className="px-3 py-2 text-right text-xs">{Number(t.total_incentive_net) > 0 ? formatINR(t.total_incentive_net) : "--"}</td>
                  <td className="px-3 py-2 text-center">{t.patient_arrived ? <span className="text-green-600 text-xs">Yes</span> : <span className="text-gray-400 text-xs">No</span>}</td>
                  <td className="px-3 py-2 text-xs text-gray-500">{t.referral_date ? new Date(t.referral_date).toLocaleDateString("en-IN") : "--"}</td>
                  {direction === "incoming" && (
                    <td className="px-3 py-2">
                      {!t.patient_arrived && <button onClick={() => markArrived(t.id)} className="text-xs text-blue-600 hover:underline">Mark Arrived</button>}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {total > 20 && (
        <div className="flex justify-center gap-2">
          <button onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page <= 1} className="border px-3 py-1 text-sm rounded disabled:opacity-50">Prev</button>
          <span className="text-sm text-gray-500 py-1">Page {page} of {Math.ceil(total / 20)}</span>
          <button onClick={() => setPage(p => p + 1)} disabled={page >= Math.ceil(total / 20)} className="border px-3 py-1 text-sm rounded disabled:opacity-50">Next</button>
        </div>
      )}
    </div>
  );
}

function IncentivesTab() {
  const [pending, setPending] = useState<any[]>([]);
  const [plans, setPlans] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<number[]>([]);
  const [msg, setMsg] = useState<string>("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [r1, r2] = await Promise.all([
        apiFetch(`${API}/api/referral/incentive/pending`),
        apiFetch(`${API}/api/referral/incentive-plans`)
      ]);
      if (r1.ok) setPending(await r1.json());
      if (r2.ok) setPlans(await r2.json());
    } catch {} finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);

  const approve = async (id: number) => {
    try {
      const r = await apiFetch(`${API}/api/referral/incentive/approve/${id}`, { method: "POST" });
      if (r.ok) { setMsg("Incentive approved"); load(); } else { const d = await r.json(); setMsg(d.error || "Failed"); }
      setTimeout(() => setMsg(""), 3000);
    } catch {}
  };

  const bulkApprove = async () => {
    if (selected.length === 0) return;
    try {
      const r = await apiFetch(`${API}/api/referral/incentive/approve-bulk`, { method: "POST", body: JSON.stringify({ transaction_ids: selected }) });
      if (r.ok) { const d = await r.json(); setMsg(`Approved: ${d.approved}, Blocked (RMP): ${d.blocked_rmp}`); setSelected([]); load(); }
      setTimeout(() => setMsg(""), 4000);
    } catch {}
  };

  const hold = async (id: number) => {
    const reason = prompt("Reason for hold:");
    if (!reason) return;
    try {
      await apiFetch(`${API}/api/referral/incentive/hold/${id}`, { method: "PUT", body: JSON.stringify({ reason }) });
      load();
    } catch {}
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-6">
        <div className="border rounded-lg p-4 bg-white">
          <h3 className="font-semibold text-gray-900 mb-3">Pending Incentive Approvals ({pending.length})</h3>
          {msg && <div className="text-xs px-3 py-2 rounded bg-blue-50 text-blue-700 border border-blue-200 mb-3">{msg}</div>}
          {selected.length > 0 && (
            <div className="flex items-center gap-2 mb-3">
              <span className="text-xs text-gray-500">{selected.length} selected</span>
              <button onClick={bulkApprove} className="bg-green-600 text-white px-3 py-1 text-xs rounded">Approve Selected</button>
              <button onClick={() => setSelected([])} className="border px-3 py-1 text-xs rounded">Clear</button>
            </div>
          )}
          {loading ? <div className="text-sm text-gray-500">Loading...</div> : pending.length === 0 ? <div className="text-xs text-gray-400">No pending approvals</div> : (
            <div className="space-y-2 max-h-96 overflow-y-auto">
              {pending.map(t => (
                <div key={t.id} className={`border rounded p-3 ${t.ai_anomaly_detected ? 'border-red-200 bg-red-50/30' : ''}`}>
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <input type="checkbox" checked={selected.includes(t.id)} onChange={e => setSelected(e.target.checked ? [...selected, t.id] : selected.filter(i => i !== t.id))} />
                      <div>
                        <span className="text-sm font-medium">{t.partner_name}</span>
                        {t.is_rmp && <span className="ml-2 text-xs text-red-600 font-medium">RMP</span>}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-sm font-bold">{formatINR(t.total_incentive_net)}</div>
                      <div className="text-xs text-gray-400">Gross: {formatINR(t.total_incentive_gross)} | TDS: {formatINR(t.tds_amount)}</div>
                    </div>
                  </div>
                  <div className="text-xs text-gray-500 mt-1">
                    Bill: {formatINR(t.net_bill_amount)} | {t.incentive_percent}% | Patient: {t.patient_first_name} {t.patient_last_name}
                  </div>
                  {t.ai_anomaly_detected && <div className="text-xs text-red-600 mt-1 font-medium">Anomaly flagged - review before approving</div>}
                  {t.compliance_flag && <div className="text-xs text-amber-600 mt-1">Flag: {t.compliance_flag?.replace(/_/g, " ")}</div>}
                  <div className="flex gap-2 mt-2">
                    <button onClick={() => approve(t.id)} disabled={t.is_rmp} className="text-xs bg-green-600 text-white px-3 py-1 rounded hover:bg-green-700 disabled:opacity-50">Approve</button>
                    <button onClick={() => hold(t.id)} className="text-xs border px-3 py-1 rounded hover:bg-gray-50">Hold</button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="border rounded-lg p-4 bg-white">
          <h3 className="font-semibold text-gray-900 mb-3">Incentive Plans ({plans.length})</h3>
          {plans.length === 0 ? <div className="text-xs text-gray-400">No plans configured</div> : (
            <div className="space-y-2 max-h-96 overflow-y-auto">
              {plans.map(p => (
                <div key={p.id} className="border rounded p-3">
                  <div className="flex items-center justify-between">
                    <div className="font-medium text-sm">{p.plan_name}</div>
                    <span className={`px-2 py-0.5 rounded text-xs ${p.is_active ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-500'}`}>{p.is_active ? 'Active' : 'Inactive'}</span>
                  </div>
                  <div className="text-xs text-gray-500 mt-1">{p.plan_description}</div>
                  <div className="text-xs text-gray-400 mt-1">
                    Type: {PARTNER_TYPES[p.partner_type] || p.partner_type || 'All'} | TDS: {p.tds_percent}% u/s {p.tds_section} | Cycle: {p.payment_cycle}
                    {p.partner_name && ` | Partner: ${p.partner_name}`}
                  </div>
                  {Array.isArray(p.incentive_rules) && p.incentive_rules.length > 0 && (
                    <div className="mt-2 text-xs">
                      {p.incentive_rules.map((r: any, i: number) => (
                        <div key={i} className="text-gray-600">{r.service_category}: {r.incentive_type === 'percentage' ? `${r.value}%` : `Rs. ${r.value}`} on {r.basis}{r.cap_per_patient ? ` (cap Rs. ${r.cap_per_patient.toLocaleString('en-IN')})` : ''}</div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function PaymentsTab() {
  const [batches, setBatches] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<string>("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await apiFetch(`${API}/api/referral/payments/batches`);
      if (r.ok) setBatches(await r.json());
    } catch {} finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);

  const createBatches = async () => {
    try {
      const r = await apiFetch(`${API}/api/referral/payments/create-batches`, { method: "POST" });
      if (r.ok) { const d = await r.json(); setMsg(`Created ${d.batches_created} payment batch(es)`); load(); }
      setTimeout(() => setMsg(""), 4000);
    } catch {}
  };

  const approveBatch = async (id: number) => {
    try {
      await apiFetch(`${API}/api/referral/payments/batches/${id}/approve`, { method: "POST" });
      load();
    } catch {}
  };

  const markPaid = async (id: number) => {
    const ref = prompt("Bank transfer reference:");
    if (!ref) return;
    try {
      await apiFetch(`${API}/api/referral/payments/batches/${id}/mark-paid`, { method: "POST", body: JSON.stringify({ payment_reference: ref }) });
      setMsg("Batch marked as paid");
      load();
      setTimeout(() => setMsg(""), 3000);
    } catch {}
  };

  const statusColor = (s: string) => {
    const m: Record<string, string> = { draft: "bg-gray-100 text-gray-600", pending_approval: "bg-amber-100 text-amber-700", approved: "bg-blue-100 text-blue-700", paid: "bg-green-100 text-green-700", cancelled: "bg-red-100 text-red-700" };
    return m[s] || "bg-gray-100 text-gray-600";
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold text-gray-900">Payment Batches</h3>
        <button onClick={createBatches} className="bg-blue-600 text-white px-4 py-2 text-sm rounded hover:bg-blue-700">Generate Payment Batches</button>
      </div>

      {msg && <div className="text-sm px-4 py-2 rounded bg-green-50 text-green-700 border border-green-200">{msg}</div>}

      {loading ? <div className="text-sm text-gray-500 py-8 text-center">Loading...</div> : batches.length === 0 ? <div className="text-sm text-gray-500 py-8 text-center bg-gray-50 rounded border">No payment batches</div> : (
        <div className="border rounded overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 border-b">
              <tr>
                <th className="text-left px-4 py-2 font-medium text-gray-600">Batch #</th>
                <th className="text-left px-4 py-2 font-medium text-gray-600">Partner</th>
                <th className="text-center px-4 py-2 font-medium text-gray-600">Txns</th>
                <th className="text-right px-4 py-2 font-medium text-gray-600">Gross</th>
                <th className="text-right px-4 py-2 font-medium text-gray-600">TDS</th>
                <th className="text-right px-4 py-2 font-medium text-gray-600">Net Payable</th>
                <th className="text-center px-4 py-2 font-medium text-gray-600">Status</th>
                <th className="text-left px-4 py-2 font-medium text-gray-600">Period</th>
                <th className="text-left px-4 py-2 font-medium text-gray-600">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {batches.map(b => (
                <tr key={b.id} className="hover:bg-gray-50">
                  <td className="px-4 py-3 font-mono text-xs">{b.batch_number}</td>
                  <td className="px-4 py-3">{b.partner_name}</td>
                  <td className="px-4 py-3 text-center">{b.transaction_count}</td>
                  <td className="px-4 py-3 text-right">{formatINR(b.total_gross_incentive)}</td>
                  <td className="px-4 py-3 text-right text-red-600">{formatINR(b.total_tds_deducted)}</td>
                  <td className="px-4 py-3 text-right font-bold">{formatINR(b.total_net_payable)}</td>
                  <td className="px-4 py-3 text-center"><span className={`px-2 py-0.5 rounded text-xs font-medium ${statusColor(b.status)}`}>{b.status?.replace(/_/g, " ")}</span></td>
                  <td className="px-4 py-3 text-xs text-gray-500">{b.batch_period_from ? new Date(b.batch_period_from).toLocaleDateString("en-IN") : "--"} to {b.batch_period_to ? new Date(b.batch_period_to).toLocaleDateString("en-IN") : "--"}</td>
                  <td className="px-4 py-3">
                    <div className="flex gap-1">
                      {b.status === "pending_approval" && <button onClick={() => approveBatch(b.id)} className="text-xs bg-green-600 text-white px-2 py-1 rounded">Approve</button>}
                      {b.status === "approved" && <button onClick={() => markPaid(b.id)} className="text-xs bg-blue-600 text-white px-2 py-1 rounded">Mark Paid</button>}
                      {b.status === "paid" && b.payment_reference && <span className="text-xs text-gray-400">Ref: {b.payment_reference}</span>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function AnalyticsTab() {
  const [perf, setPerf] = useState<any[]>([]);
  const [leakage, setLeakage] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      try {
        const [r1, r2] = await Promise.all([
          apiFetch(`${API}/api/referral/analytics/partner-performance`),
          apiFetch(`${API}/api/referral/analytics/leakage`)
        ]);
        if (r1.ok) setPerf(await r1.json());
        if (r2.ok) setLeakage(await r2.json());
      } catch {} finally { setLoading(false); }
    })();
  }, []);

  if (loading) return <div className="text-sm text-gray-500 py-8 text-center">Loading analytics...</div>;

  return (
    <div className="space-y-6">
      <div className="border rounded-lg p-4 bg-white">
        <h3 className="font-semibold text-gray-900 mb-3">Partner Performance Matrix</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 border-b">
              <tr>
                <th className="text-left px-3 py-2 font-medium text-gray-600">Partner</th>
                <th className="text-left px-3 py-2 font-medium text-gray-600">Type</th>
                <th className="text-center px-3 py-2 font-medium text-gray-600">Total Refs</th>
                <th className="text-center px-3 py-2 font-medium text-gray-600">This Month</th>
                <th className="text-right px-3 py-2 font-medium text-gray-600">Revenue</th>
                <th className="text-right px-3 py-2 font-medium text-gray-600">Incentive Paid</th>
                <th className="text-right px-3 py-2 font-medium text-gray-600">ROI</th>
                <th className="text-center px-3 py-2 font-medium text-gray-600">Show Rate</th>
                <th className="text-center px-3 py-2 font-medium text-gray-600">Health</th>
                <th className="text-center px-3 py-2 font-medium text-gray-600">Flags</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {perf.map(p => {
                const band = healthBand(p.partner_health_score);
                return (
                  <tr key={p.id} className="hover:bg-gray-50">
                    <td className="px-3 py-2">
                      <div className="font-medium">{p.partner_name}</div>
                      <div className="text-xs text-gray-400">{p.city}</div>
                    </td>
                    <td className="px-3 py-2 text-xs">{PARTNER_TYPES[p.partner_type] || p.partner_type}</td>
                    <td className="px-3 py-2 text-center">{p.total_referrals}</td>
                    <td className="px-3 py-2 text-center font-medium">{p.this_month}</td>
                    <td className="px-3 py-2 text-right">{formatINR(p.total_revenue)}</td>
                    <td className="px-3 py-2 text-right">{formatINR(p.total_incentive_paid)}</td>
                    <td className="px-3 py-2 text-right font-medium">{Number(p.roi).toFixed(1)}x</td>
                    <td className="px-3 py-2 text-center">{Number(p.show_rate).toFixed(0)}%</td>
                    <td className="px-3 py-2 text-center"><span className={`px-2 py-0.5 rounded text-xs font-medium ${HEALTH_BANDS[band]?.color}`}>{Number(p.partner_health_score).toFixed(0)}</span></td>
                    <td className="px-3 py-2 text-center">
                      {p.is_rmp && <span className="px-1.5 py-0.5 bg-red-100 text-red-600 rounded text-xs">RMP</span>}
                      {!p.kyc_verified && <span className="px-1.5 py-0.5 bg-amber-100 text-amber-600 rounded text-xs ml-1">No KYC</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {leakage && (
        <div className="border rounded-lg p-4 bg-white">
          <h3 className="font-semibold text-gray-900 mb-1">Revenue Leakage Analysis</h3>
          <p className="text-xs text-gray-500 mb-3">Outgoing referrals where in-house capability may exist (last 3 months)</p>
          {leakage.leakage_items?.length === 0 ? <div className="text-xs text-gray-400">No revenue leakage detected</div> : (
            <>
              <div className="text-sm font-bold text-red-600 mb-3">Total Estimated Monthly Loss: {formatINR(leakage.total_estimated_loss)}</div>
              <table className="w-full text-sm">
                <thead className="bg-gray-50 border-b">
                  <tr>
                    <th className="text-left px-3 py-2 font-medium text-gray-600">Specialty</th>
                    <th className="text-center px-3 py-2 font-medium text-gray-600">Outgoing Count</th>
                    <th className="text-right px-3 py-2 font-medium text-gray-600">Estimated Loss</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {leakage.leakage_items.map((item: any, i: number) => (
                    <tr key={i}>
                      <td className="px-3 py-2">{item.specialty_needed || "Unknown"}</td>
                      <td className="px-3 py-2 text-center">{item.outgoing_count}</td>
                      <td className="px-3 py-2 text-right text-red-600 font-medium">{formatINR(item.estimated_loss)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function ComplianceTab() {
  const [logs, setLogs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = filter ? `?severity=${filter}` : "";
      const r = await apiFetch(`${API}/api/referral/compliance/audit-log${qs}`);
      if (r.ok) setLogs(await r.json());
    } catch {} finally { setLoading(false); }
  }, [filter]);

  useEffect(() => { load(); }, [load]);

  const sevColor = (s: string) => s === "critical" ? "bg-red-100 text-red-700" : s === "warning" ? "bg-amber-100 text-amber-700" : "bg-gray-100 text-gray-600";

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold text-gray-900">Compliance Audit Log</h3>
        <div className="flex gap-2">
          {["", "critical", "warning", "info"].map(s => (
            <button key={s} onClick={() => setFilter(s)} className={`px-3 py-1 text-xs rounded border ${filter === s ? "bg-blue-50 border-blue-300 text-blue-700" : "hover:bg-gray-50"}`}>
              {s || "All"}
            </button>
          ))}
        </div>
      </div>

      <div className="bg-red-50 border border-red-200 rounded-lg p-4">
        <div className="text-sm font-medium text-red-800">RMP Compliance Notice</div>
        <div className="text-xs text-red-700 mt-1">Per NMC Professional Conduct Regulations, incentive payments to Registered Medical Practitioners (RMPs) are permanently blocked at the middleware level. No override is possible. All RMP incentive attempts are logged here.</div>
      </div>

      {loading ? <div className="text-sm text-gray-500 py-8 text-center">Loading...</div> : logs.length === 0 ? <div className="text-sm text-gray-500 py-8 text-center bg-gray-50 rounded border">No audit log entries</div> : (
        <div className="space-y-2">
          {logs.map(l => (
            <div key={l.id} className={`border rounded p-3 ${l.severity === 'critical' ? 'border-red-200' : l.severity === 'warning' ? 'border-amber-200' : ''}`}>
              <div className="flex items-center gap-2">
                <span className={`px-2 py-0.5 rounded text-xs font-medium ${sevColor(l.severity)}`}>{l.severity?.toUpperCase()}</span>
                <span className="text-xs text-gray-500 bg-gray-100 px-2 py-0.5 rounded">{l.event_type?.replace(/_/g, " ")}</span>
                {l.partner_name && <span className="text-xs text-gray-500">| {l.partner_name}</span>}
                <span className="text-xs text-gray-400 ml-auto">{new Date(l.created_at).toLocaleString("en-IN")}</span>
              </div>
              <div className="text-sm text-gray-700 mt-1">{l.event_description}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
