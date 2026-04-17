import { authFetch } from "@/lib/authFetch";
import { useState, useEffect } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

const API = "/api";
const getToken = () => localStorage.getItem("hims_access_token") || "";
const apiFetch = async (url: string, opts?: any) => {
  const r = await authFetch(`${API}${url}`, { ...opts, headers: { "Content-Type": "application/json", Authorization: `Bearer ${getToken()}`, ...opts?.headers } });
  if (opts?.raw) return r;
  const data = await r.json();
  if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`);
  return data;
};

const feedStatusColor: Record<string, string> = {
  draft: "bg-gray-100 text-gray-800", finalized: "bg-blue-100 text-blue-800",
  sent: "bg-emerald-100 text-emerald-800", processed: "bg-purple-100 text-purple-800",
};

export default function PayrollFeedTab() {
  const [subView, setSubView] = useState("generate");
  return (
    <Tabs value={subView} onValueChange={setSubView}>
      <TabsList className="mb-4">
        <TabsTrigger value="generate">Generate Feed</TabsTrigger>
        <TabsTrigger value="review">Review & Approve</TabsTrigger>
        <TabsTrigger value="summary">Summary</TabsTrigger>
      </TabsList>
      <TabsContent value="generate"><GenerateFeed /></TabsContent>
      <TabsContent value="review"><ReviewFeed /></TabsContent>
      <TabsContent value="summary"><FeedSummary /></TabsContent>
    </Tabs>
  );
}

function GenerateFeed() {
  const now = new Date();
  const firstOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const lastOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  const [periodFrom, setPeriodFrom] = useState(firstOfMonth.toISOString().split('T')[0]);
  const [periodTo, setPeriodTo] = useState(lastOfMonth.toISOString().split('T')[0]);
  const [generating, setGenerating] = useState(false);
  const [result, setResult] = useState<any>(null);

  const generate = async () => {
    setGenerating(true); setResult(null);
    try {
      const data = await apiFetch("/roster/payroll-feed/generate", {
        method: "POST", body: JSON.stringify({ period_from: periodFrom, period_to: periodTo }),
      });
      setResult(data);
    } catch (e: any) { setResult({ error: e.message }); }
    setGenerating(false);
  };

  return (
    <div className="space-y-4 max-w-xl">
      <h3 className="font-semibold">Generate Payroll Attendance Feed</h3>
      <p className="text-xs text-gray-500">Aggregates all roster assignments, attendance records, on-call data, and allowances for the selected period.</p>
      <div className="flex gap-3 items-end">
        <div><Label>Period From</Label><Input type="date" value={periodFrom} onChange={e => setPeriodFrom(e.target.value)} /></div>
        <div><Label>Period To</Label><Input type="date" value={periodTo} onChange={e => setPeriodTo(e.target.value)} /></div>
        <Button onClick={generate} disabled={generating}>{generating ? "Generating..." : "Generate"}</Button>
      </div>

      {result && (
        <Card><CardContent className="p-4">
          {result.error ? <p className="text-red-600">{result.error}</p> : (
            <div className="space-y-2">
              <p className="text-sm font-medium">Feed generated for {result.generated} staff members</p>
              <p className="text-xs text-gray-500">Period: {result.period?.from} to {result.period?.to}</p>
            </div>
          )}
        </CardContent></Card>
      )}
    </div>
  );
}

function ReviewFeed() {
  const now = new Date();
  const firstOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const lastOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  const [periodFrom, setPeriodFrom] = useState(firstOfMonth.toISOString().split('T')[0]);
  const [periodTo, setPeriodTo] = useState(lastOfMonth.toISOString().split('T')[0]);
  const [feeds, setFeeds] = useState<any[]>([]);
  const [totalCost, setTotalCost] = useState(0);
  const [msg, setMsg] = useState("");

  const load = () => {
    apiFetch(`/roster/payroll-feed?period_from=${periodFrom}&period_to=${periodTo}`).then(d => {
      setFeeds(d.feeds || []);
      setTotalCost(d.totalCost || 0);
    }).catch(() => {});
  };
  useEffect(() => { load(); }, [periodFrom, periodTo]);

  const finalizeAll = async () => {
    await apiFetch("/roster/payroll-feed/finalize-all", { method: "POST", body: JSON.stringify({ period_from: periodFrom, period_to: periodTo }) });
    setMsg("All feeds finalized");
    load();
  };

  const sendToPayroll = async () => {
    const r = await apiFetch("/roster/payroll-feed/send", { method: "POST", body: JSON.stringify({ period_from: periodFrom, period_to: periodTo }) });
    setMsg(`Sent ${r.sent} feeds. Reference: ${r.referenceNumber}`);
    load();
  };

  const exportCSV = async () => {
    const r = await authFetch(`${API}/roster/payroll-feed/export?period_from=${periodFrom}&period_to=${periodTo}`, { headers: { Authorization: `Bearer ${getToken()}` } });
    const blob = await r.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `payroll_feed_${periodFrom}_${periodTo}.csv`;
    a.click(); URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      <div className="flex gap-3 items-end flex-wrap">
        <div><Label>From</Label><Input type="date" value={periodFrom} onChange={e => setPeriodFrom(e.target.value)} /></div>
        <div><Label>To</Label><Input type="date" value={periodTo} onChange={e => setPeriodTo(e.target.value)} /></div>
        <Button variant="outline" size="sm" onClick={load}>Load</Button>
        <Button variant="outline" size="sm" onClick={exportCSV}>Export CSV</Button>
        <Button variant="outline" size="sm" onClick={finalizeAll}>Finalize All</Button>
        <Button size="sm" onClick={sendToPayroll}>Approve & Send</Button>
      </div>
      {msg && <p className="text-sm text-emerald-600">{msg}</p>}

      <div className="border rounded-lg overflow-auto max-h-[500px]">
        <table className="w-full text-xs">
          <thead className="bg-gray-50 sticky top-0"><tr>
            <th className="text-left p-2">Staff</th><th className="text-right p-1">Sched</th>
            <th className="text-right p-1">Present</th><th className="text-right p-1">Absent</th>
            <th className="text-right p-1">Hours</th><th className="text-right p-1">Night</th>
            <th className="text-right p-1">Wknd</th><th className="text-right p-1">Holiday</th>
            <th className="text-right p-1">OT Hrs</th><th className="text-right p-1">OT Amt</th>
            <th className="text-right p-1">On-Call</th><th className="text-right p-1">Callout</th>
            <th className="text-right p-1">Late Ded</th><th className="text-right p-1">Absent Ded</th>
            <th className="text-right p-1 font-bold">Net</th>
            <th className="text-left p-1">Status</th>
          </tr></thead>
          <tbody>{feeds.map(f => {
            const isException = parseFloat(f.ot_hours_total) > 20 || parseInt(f.total_absent_days) > 3;
            return (
              <tr key={f.id} className={`border-t hover:bg-gray-50 ${isException ? 'bg-amber-50' : ''}`}>
                <td className="p-2 whitespace-nowrap">{f.staff_name}</td>
                <td className="p-1 text-right">{f.total_scheduled_shifts}</td>
                <td className="p-1 text-right">{f.total_present_shifts}</td>
                <td className="p-1 text-right">{f.total_absent_days > 0 ? <span className="text-red-600 font-medium">{f.total_absent_days}</span> : '0'}</td>
                <td className="p-1 text-right">{f.total_hours_worked}</td>
                <td className="p-1 text-right">{f.night_shifts_count} <span className="text-gray-400">({f.night_allowance_total})</span></td>
                <td className="p-1 text-right">{f.weekend_shifts_count} <span className="text-gray-400">({f.weekend_allowance_total})</span></td>
                <td className="p-1 text-right">{f.holiday_shifts_count} <span className="text-gray-400">({f.holiday_allowance_total})</span></td>
                <td className="p-1 text-right">{parseFloat(f.ot_hours_total) > 20 ? <span className="text-amber-600 font-medium">{f.ot_hours_total}</span> : f.ot_hours_total}</td>
                <td className="p-1 text-right">{f.ot_amount_total}</td>
                <td className="p-1 text-right">{f.oncall_days_count} <span className="text-gray-400">({f.oncall_standing_allowance_total})</span></td>
                <td className="p-1 text-right">{f.oncall_callout_count} <span className="text-gray-400">({f.oncall_callout_allowance_total})</span></td>
                <td className="p-1 text-right text-red-600">{parseFloat(f.late_deduction_amount) > 0 ? `-${f.late_deduction_amount}` : '0'}</td>
                <td className="p-1 text-right text-red-600">{parseFloat(f.absent_deduction_amount) > 0 ? `-${f.absent_deduction_amount}` : '0'}</td>
                <td className="p-1 text-right font-bold">{f.net_roster_component}</td>
                <td className="p-1"><Badge className={`text-[9px] ${feedStatusColor[f.status] || ''}`}>{f.status}</Badge></td>
              </tr>
            );
          })}</tbody>
          {feeds.length > 0 && (
            <tfoot className="bg-gray-100 font-medium"><tr>
              <td className="p-2">Total ({feeds.length} staff)</td>
              <td className="p-1 text-right">{feeds.reduce((s, f) => s + (f.total_scheduled_shifts || 0), 0)}</td>
              <td className="p-1 text-right">{feeds.reduce((s, f) => s + (f.total_present_shifts || 0), 0)}</td>
              <td className="p-1 text-right">{feeds.reduce((s, f) => s + (f.total_absent_days || 0), 0)}</td>
              <td className="p-1 text-right">{feeds.reduce((s, f) => s + parseFloat(f.total_hours_worked || 0), 0).toFixed(1)}</td>
              <td colSpan={4}></td>
              <td className="p-1 text-right">{feeds.reduce((s, f) => s + parseFloat(f.ot_amount_total || 0), 0).toFixed(2)}</td>
              <td colSpan={2}></td>
              <td className="p-1 text-right text-red-600">-{feeds.reduce((s, f) => s + parseFloat(f.late_deduction_amount || 0), 0).toFixed(2)}</td>
              <td className="p-1 text-right text-red-600">-{feeds.reduce((s, f) => s + parseFloat(f.absent_deduction_amount || 0), 0).toFixed(2)}</td>
              <td className="p-1 text-right font-bold">{totalCost.toFixed(2)}</td>
              <td></td>
            </tr></tfoot>
          )}
        </table>
        {feeds.length === 0 && <p className="text-center text-sm text-gray-400 py-8">No payroll feeds for this period. Generate first.</p>}
      </div>
    </div>
  );
}

function FeedSummary() {
  const now = new Date();
  const firstOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const lastOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  const [periodFrom, setPeriodFrom] = useState(firstOfMonth.toISOString().split('T')[0]);
  const [periodTo, setPeriodTo] = useState(lastOfMonth.toISOString().split('T')[0]);
  const [data, setData] = useState<any>(null);

  const load = () => apiFetch(`/roster/payroll-feed/summary?period_from=${periodFrom}&period_to=${periodTo}`).then(setData).catch(() => {});

  return (
    <div className="space-y-4">
      <div className="flex gap-3 items-end">
        <div><Label>From</Label><Input type="date" value={periodFrom} onChange={e => setPeriodFrom(e.target.value)} /></div>
        <div><Label>To</Label><Input type="date" value={periodTo} onChange={e => setPeriodTo(e.target.value)} /></div>
        <Button onClick={load}>Load Summary</Button>
      </div>

      {data && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            {[
              { label: "Staff Count", value: data.totals?.staff_count || 0, color: "text-gray-800" },
              { label: "Total Hours", value: parseFloat(data.totals?.total_hours || 0).toFixed(1), color: "text-blue-700" },
              { label: "Total OT Hours", value: parseFloat(data.totals?.total_ot || 0).toFixed(1), color: "text-purple-700" },
              { label: "Total Earnings", value: parseFloat(data.totals?.total_earnings || 0).toFixed(0), color: "text-emerald-700" },
              { label: "Net Total", value: parseFloat(data.totals?.net_total || 0).toFixed(0), color: "text-gray-900" },
            ].map(c => (
              <Card key={c.label}><CardContent className="p-3 text-center">
                <p className={`text-xl font-bold ${c.color}`}>{c.value}</p>
                <p className="text-[10px] text-gray-500 mt-1">{c.label}</p>
              </CardContent></Card>
            ))}
          </div>

          {data.exceptions?.length > 0 && (
            <Card><CardHeader className="pb-2"><CardTitle className="text-sm text-amber-700">Exceptions Requiring Review</CardTitle></CardHeader>
              <CardContent>
                <div className="space-y-1">{data.exceptions.map((e: any) => (
                  <div key={e.id} className="flex justify-between text-xs border-b py-1">
                    <span>{e.staff_name}</span>
                    <div className="flex gap-2">
                      {parseFloat(e.ot_hours_total) > 20 && <Badge className="text-[9px] bg-amber-100 text-amber-800">OT: {e.ot_hours_total}h</Badge>}
                      {parseInt(e.total_absent_days) > 3 && <Badge className="text-[9px] bg-red-100 text-red-800">Absent: {e.total_absent_days}d</Badge>}
                    </div>
                  </div>
                ))}</div>
              </CardContent>
            </Card>
          )}

          {data.staffWithViolations?.length > 0 && (
            <Card><CardHeader className="pb-2"><CardTitle className="text-sm text-red-700">Staff with Open Compliance Violations</CardTitle></CardHeader>
              <CardContent>
                <div className="space-y-1">{data.staffWithViolations.map((s: any) => (
                  <div key={s.staff_id} className="flex justify-between text-xs border-b py-1">
                    <span>{s.staff_name}</span>
                    <Badge variant="destructive" className="text-[9px]">{s.violation_count} violations</Badge>
                  </div>
                ))}</div>
              </CardContent>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}
