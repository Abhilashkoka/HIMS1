import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { authFetch } from "@/lib/authFetch";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ShieldCheck, Download, FileText, RefreshCw, AlertTriangle } from "lucide-react";
import { VcSubNav } from "@/pages/vc/components/VcSubNav";

const API = import.meta.env.VITE_API_URL || "/api";
const headers = () => ({
  "Content-Type": "application/json",
  Authorization: `Bearer ${localStorage.getItem("hims_access_token") || ""}`,
});
const apiGet = async (url: string) => {
  const r = await authFetch(`${API}${url}`, { headers: headers() });
  if (!r.ok) throw new Error(await r.text());
  return r.json();
};

const SEVERITY_COLOR: Record<string, string> = {
  info: "bg-slate-50 text-slate-700 border-slate-200",
  warning: "bg-amber-50 text-amber-800 border-amber-300",
  critical: "bg-red-50 text-red-800 border-red-300",
};

function exportCSV(rows: any[], filename: string) {
  if (!rows.length) return;
  const keys = ["occurred_at", "event_type", "severity", "subject", "description", "patient_name", "doctor_name", "actor_role", "appointment_id"];
  const csv = [
    keys.join(","),
    ...rows.map((r) => keys.map((k) => {
      const v = r[k];
      if (v == null) return "";
      const s = String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    }).join(",")),
  ].join("\n");
  const blob = new Blob([csv], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = `${filename}.csv`; a.click();
  URL.revokeObjectURL(url);
}

function escapeHtml(v: unknown): string {
  if (v == null) return "";
  return String(v)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function exportPDF(rows: any[]) {
  if (!rows.length) return;
  const safeSeverity = (s: any) => /^[a-z_]+$/i.test(String(s ?? "")) ? String(s) : "info";
  const html = `<html><head><title>VC Compliance Log</title>
    <style>body{font-family:Arial;margin:20px}table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccc;padding:6px 8px;font-size:11px;text-align:left;vertical-align:top}th{background:#f5f5f5}h1{font-size:16px;margin-bottom:4px}.s-critical{background:#fee2e2}.s-warning{background:#fef3c7}</style>
    </head><body>
    <h1>VC Compliance Log</h1>
    <p>Generated: ${escapeHtml(new Date().toLocaleString())} · ${rows.length} entries</p>
    <table>
      <tr><th>When</th><th>Type</th><th>Severity</th><th>Subject</th><th>Description</th><th>Patient</th><th>Doctor</th><th>Actor</th></tr>
      ${rows.map((r) => `<tr class="s-${escapeHtml(safeSeverity(r.severity))}"><td>${escapeHtml(new Date(r.occurred_at).toLocaleString())}</td><td>${escapeHtml(r.event_type)}</td><td>${escapeHtml(r.severity)}</td><td>${escapeHtml(r.subject)}</td><td>${escapeHtml(r.description)}</td><td>${escapeHtml(r.patient_name)}</td><td>${escapeHtml(r.doctor_name)}</td><td>${escapeHtml(r.actor_role)}</td></tr>`).join("")}
    </table></body></html>`;
  const blob = new Blob([html], { type: "text/html" });
  const url = URL.createObjectURL(blob);
  const w = window.open(url);
  setTimeout(() => { w?.print(); URL.revokeObjectURL(url); }, 600);
}

export default function VcCompliance() {
  const [eventType, setEventType] = useState<string>("");
  const [severity, setSeverity] = useState<string>("");
  const [fromDate, setFromDate] = useState<string>("");
  const [toDate, setToDate] = useState<string>("");
  const [q, setQ] = useState<string>("");

  const params = new URLSearchParams();
  if (eventType) params.set("eventType", eventType);
  if (severity) params.set("severity", severity);
  if (fromDate) params.set("fromDate", fromDate);
  if (toDate) params.set("toDate", toDate);
  if (q) params.set("q", q);

  const { data, isLoading, isError, refetch, isFetching } = useQuery({
    queryKey: ["vc-compliance", params.toString()],
    queryFn: () => apiGet(`/vc/compliance?${params.toString()}`),
  });

  const rows = data?.rows ?? [];
  const eventTypes: { event_type: string; count: number }[] = data?.event_types ?? [];

  return (
    <div className="p-6 space-y-6" data-testid="vc-compliance">
      <VcSubNav />
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <ShieldCheck className="h-7 w-7 text-emerald-600" />
            VC Compliance Log
          </h1>
          <p className="text-sm text-muted-foreground mt-1">Audit trail of consents, recordings, AI invocations, and policy events.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isFetching} data-testid="btn-refresh"><RefreshCw className={`h-4 w-4 mr-1 ${isFetching ? "animate-spin" : ""}`} />Refresh</Button>
          <Button variant="outline" size="sm" onClick={() => exportCSV(rows, "vc_compliance")} disabled={!rows.length} data-testid="btn-csv"><Download className="h-4 w-4 mr-1" />CSV</Button>
          <Button variant="outline" size="sm" onClick={() => exportPDF(rows)} disabled={!rows.length} data-testid="btn-pdf"><FileText className="h-4 w-4 mr-1" />PDF</Button>
        </div>
      </div>

      <Card>
        <CardContent className="p-4 grid grid-cols-1 md:grid-cols-6 gap-3">
          <div>
            <Label className="text-xs">Event Type</Label>
            <Select value={eventType || "all"} onValueChange={(v) => setEventType(v === "all" ? "" : v)}>
              <SelectTrigger data-testid="filter-event-type"><SelectValue placeholder="All" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All</SelectItem>
                {eventTypes.map((e) => <SelectItem key={e.event_type} value={e.event_type}>{e.event_type} ({e.count})</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Severity</Label>
            <Select value={severity || "all"} onValueChange={(v) => setSeverity(v === "all" ? "" : v)}>
              <SelectTrigger data-testid="filter-severity"><SelectValue placeholder="All" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All</SelectItem>
                <SelectItem value="info">Info</SelectItem>
                <SelectItem value="warning">Warning</SelectItem>
                <SelectItem value="critical">Critical</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">From</Label>
            <Input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} data-testid="filter-from" />
          </div>
          <div>
            <Label className="text-xs">To</Label>
            <Input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} data-testid="filter-to" />
          </div>
          <div className="md:col-span-2">
            <Label className="text-xs">Search</Label>
            <Input placeholder="Subject or description…" value={q} onChange={(e) => setQ(e.target.value)} data-testid="filter-q" />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Entries {rows.length ? `(${rows.length})` : ""}</CardTitle>
        </CardHeader>
        <CardContent>
          {isLoading && <div className="space-y-2">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}</div>}
          {isError && <div className="border border-red-200 bg-red-50 rounded p-4 flex items-center gap-2 text-red-700"><AlertTriangle className="h-4 w-4" />Failed to load compliance log.</div>}
          {!isLoading && !isError && rows.length === 0 && <p className="text-sm text-muted-foreground text-center py-10">No entries match your filters.</p>}
          {!isLoading && rows.length > 0 && (
            <div className="overflow-x-auto border rounded-lg">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-xs uppercase text-muted-foreground">
                  <tr>
                    <th className="text-left p-2">When</th>
                    <th className="text-left p-2">Type</th>
                    <th className="text-left p-2">Severity</th>
                    <th className="text-left p-2">Subject</th>
                    <th className="text-left p-2">Description</th>
                    <th className="text-left p-2">Patient</th>
                    <th className="text-left p-2">Doctor</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r: any) => (
                    <tr key={r.id} className="border-t" data-testid={`compliance-row-${r.id}`}>
                      <td className="p-2 whitespace-nowrap">{new Date(r.occurred_at).toLocaleString()}</td>
                      <td className="p-2"><Badge variant="outline">{r.event_type}</Badge></td>
                      <td className="p-2"><Badge variant="outline" className={SEVERITY_COLOR[r.severity] ?? ""}>{r.severity}</Badge></td>
                      <td className="p-2">{r.subject ?? "—"}</td>
                      <td className="p-2 max-w-xs truncate" title={r.description ?? ""}>{r.description ?? "—"}</td>
                      <td className="p-2">{r.patient_name ?? "—"}</td>
                      <td className="p-2">{r.doctor_name ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
