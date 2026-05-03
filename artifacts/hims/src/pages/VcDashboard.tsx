import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { authFetch } from "@/lib/authFetch";
import useSocketWidget from "@/hooks/useSocketWidget";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Link } from "wouter";
import {
  Video, Users, Clock, AlertCircle, Settings as SettingsIcon,
  TrendingUp, Activity, Sparkles, FileText, ChevronRight, Loader2
} from "lucide-react";
import { VcSubNav } from "@/pages/vc/components/VcSubNav";

const API = import.meta.env.VITE_API_URL || "/api";
const getToken = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({
  "Content-Type": "application/json",
  Authorization: `Bearer ${getToken()}`,
});
const apiGet = async (url: string) => {
  const r = await authFetch(`${API}${url}`, { headers: headers() });
  if (!r.ok) throw new Error(await r.text());
  return r.json();
};
const apiPost = async (url: string, body: any = {}) => {
  const r = await authFetch(`${API}${url}`, {
    method: "POST", headers: headers(), body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(await r.text());
  return r.json();
};

interface AppointmentRow {
  id: number;
  patient_name: string;
  doctor_name: string;
  status: string;
  scheduled_at: string;
  reason_text?: string;
  ai_triage_flag?: string | null;
  no_show_probability?: number | null;
  chief_complaint?: string;
  subscription_covered?: boolean;
}

const STATUS_COLOR: Record<string, string> = {
  scheduled: "bg-blue-50 text-blue-700 border-blue-200",
  checked_in: "bg-amber-50 text-amber-700 border-amber-200",
  in_consultation: "bg-emerald-50 text-emerald-700 border-emerald-200",
  completed: "bg-slate-50 text-slate-600 border-slate-200",
  cancelled: "bg-rose-50 text-rose-700 border-rose-200",
  no_show: "bg-red-50 text-red-700 border-red-200",
};

function fmtTime(iso: string) {
  try { return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); }
  catch { return iso; }
}

function RiskBadge({ p }: { p?: number | null }) {
  if (p == null) return null;
  const pct = Math.round(p * 100);
  if (pct >= 70) return <Badge variant="outline" className="text-red-700 border-red-300 bg-red-50" data-testid={`risk-high-${pct}`}>High no-show {pct}%</Badge>;
  if (pct >= 40) return <Badge variant="outline" className="text-amber-700 border-amber-300 bg-amber-50">Med {pct}%</Badge>;
  return <Badge variant="outline" className="text-emerald-700 border-emerald-300 bg-emerald-50">Low {pct}%</Badge>;
}

function KpiCard({ label, value, icon: Icon, sub, accent }: any) {
  return (
    <Card>
      <CardContent className="p-4">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-xs text-muted-foreground uppercase tracking-wide">{label}</div>
            <div className="text-2xl font-semibold mt-1" data-testid={`kpi-${label.toLowerCase().replace(/\s+/g, "-")}`}>{value}</div>
            {sub && <div className="text-xs text-muted-foreground mt-1">{sub}</div>}
          </div>
          <div className={`p-2 rounded-md ${accent || "bg-sky-50 text-sky-600"}`}>
            <Icon className="h-5 w-5" />
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function PreBriefDialog({ appointmentId, open, onClose }: { appointmentId: number | null; open: boolean; onClose: () => void }) {
  const { data, isLoading, isError } = useQuery({
    queryKey: ["vc-prebrief", appointmentId],
    queryFn: () => apiPost(`/vc/ai/patient-brief/${appointmentId}`),
    enabled: open && !!appointmentId,
    staleTime: 60_000,
  });
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-purple-600" />
            AI Pre-Brief
            {data?.cached && <Badge variant="outline" className="text-xs ml-2">Cached</Badge>}
          </DialogTitle>
        </DialogHeader>
        {isLoading && <div className="py-6 text-center text-sm"><Loader2 className="h-5 w-5 animate-spin inline mr-2" />Generating brief…</div>}
        {isError && <p className="text-sm text-red-600">Failed to generate pre-brief.</p>}
        {data?.brief && (
          <div className="space-y-3 text-sm">
            {data.brief.summary && <p className="leading-relaxed">{data.brief.summary}</p>}
            {Array.isArray(data.brief.key_points) && data.brief.key_points.length > 0 && (
              <div>
                <div className="font-medium mb-1">Key Points</div>
                <ul className="list-disc pl-5 space-y-1 text-muted-foreground">
                  {data.brief.key_points.map((kp: string, i: number) => <li key={i}>{kp}</li>)}
                </ul>
              </div>
            )}
            {Array.isArray(data.brief.suggested_questions) && data.brief.suggested_questions.length > 0 && (
              <div>
                <div className="font-medium mb-1">Suggested Questions</div>
                <ul className="list-disc pl-5 space-y-1 text-muted-foreground">
                  {data.brief.suggested_questions.map((q: string, i: number) => <li key={i}>{q}</li>)}
                </ul>
              </div>
            )}
            {Array.isArray(data.brief.red_flags) && data.brief.red_flags.length > 0 && (
              <div className="border border-red-200 bg-red-50 rounded p-3">
                <div className="font-medium mb-1 text-red-700 flex items-center gap-1"><AlertCircle className="h-4 w-4" />Red Flags</div>
                <ul className="list-disc pl-5 space-y-1 text-red-700">
                  {data.brief.red_flags.map((r: string, i: number) => <li key={i}>{r}</li>)}
                </ul>
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export default function VcDashboard() {
  const [briefId, setBriefId] = useState<number | null>(null);
  const token = getToken();

  // Realtime widgets via the existing Socket.IO dashboard infrastructure.
  const waitingW = useSocketWidget("vc_waiting_room_count", token);
  const activeW = useSocketWidget("vc_active_sessions_count", token);
  const todayW = useSocketWidget("vc_today_appointments", token);

  const todayQ = useQuery({
    queryKey: ["vc-dashboard-today"],
    queryFn: () => apiGet("/vc/dashboard/today"),
    refetchInterval: 30_000,
  });
  const insightsQ = useQuery({
    queryKey: ["vc-dashboard-insights"],
    queryFn: () => apiGet("/vc/dashboard/insights"),
    refetchInterval: 60_000,
  });
  const branchQ = useQuery({
    queryKey: ["vc-dashboard-branch"],
    queryFn: () => apiGet("/vc/dashboard/branch"),
  });

  const kpis = todayQ.data?.kpis || {};
  const appts: AppointmentRow[] = todayQ.data?.appointments || [];
  const insights = insightsQ.data || {};
  const branch = branchQ.data || {};

  // Prefer realtime socket widget values when available; fall back to
  // the REST KPI snapshot from /vc/dashboard/today.
  const waiting = waitingW.data?.value ?? waitingW.data?.count ?? kpis.waiting ?? 0;
  const activeSessions = activeW.data?.value ?? activeW.data?.count ?? kpis.active_sessions ?? 0;
  const todayTotal = todayW.data?.value ?? todayW.data?.count ?? kpis.total_today ?? 0;

  return (
    <div className="p-6 space-y-6" data-testid="vc-dashboard">
      <VcSubNav />
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Video className="h-7 w-7 text-sky-600" />
            Virtual Consultation
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Today's appointments, live sessions, and AI insights.
          </p>
        </div>
        <div className="flex gap-2">
          <Link href="/vc/compliance">
            <Button variant="outline" size="sm" data-testid="btn-vc-compliance"><FileText className="h-4 w-4 mr-1" />Compliance</Button>
          </Link>
          <Link href="/vc/reports">
            <Button variant="outline" size="sm" data-testid="btn-vc-reports"><TrendingUp className="h-4 w-4 mr-1" />Reports</Button>
          </Link>
          <Link href="/vc/settings">
            <Button variant="outline" size="sm" data-testid="btn-vc-settings"><SettingsIcon className="h-4 w-4 mr-1" />Settings</Button>
          </Link>
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <KpiCard label="Today" value={todayTotal} icon={Video} sub={`${kpis.completed ?? 0} done · ${kpis.upcoming ?? 0} upcoming`} />
        <KpiCard label="Waiting Room" value={waiting} icon={Users} accent="bg-amber-50 text-amber-600" sub={kpis.longest_wait_min ? `${kpis.longest_wait_min}m longest` : (waitingW.isLive ? "live" : "—")} />
        <KpiCard label="Active Sessions" value={activeSessions} icon={Activity} accent="bg-emerald-50 text-emerald-600" sub={activeW.isLive ? "live" : undefined} />
        <KpiCard label="High No-Show Risk" value={kpis.high_risk ?? 0} icon={AlertCircle} accent="bg-red-50 text-red-600" sub="≥70% probability" />
      </div>

      {branch?.is_vc_only && (
        <Card data-testid="vc-only-branch-panel">
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <Activity className="h-4 w-4 text-sky-600" />
              VC-Only Branch — {branch?.branch?.name ?? "Branch"}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <div className="text-xs uppercase text-muted-foreground tracking-wide mb-2">Bookings Heatmap (28d)</div>
                {(branch.heatmap ?? []).length === 0 && <p className="text-xs text-muted-foreground">No data.</p>}
                <div className="grid grid-cols-8 gap-px bg-slate-200 text-[10px]" style={{ gridTemplateColumns: "auto repeat(7, 1fr)" }}>
                  <div></div>
                  {["Sun","Mon","Tue","Wed","Thu","Fri","Sat"].map((d) => <div key={d} className="bg-white px-1 text-center">{d}</div>)}
                  {Array.from({ length: 24 }).map((_, h) => (
                    <>
                      <div key={`l${h}`} className="bg-white px-1 text-right">{h}:00</div>
                      {Array.from({ length: 7 }).map((_, dow) => {
                        const cell = (branch.heatmap as any[]).find((c) => c.dow === dow && c.hour === h);
                        const v = cell?.bookings ?? 0;
                        const intensity = Math.min(1, v / 8);
                        const bg = v === 0 ? "#fff" : `rgba(14,165,233,${0.15 + intensity * 0.85})`;
                        return <div key={`${dow}-${h}`} className="text-center" style={{ background: bg }} title={`${v} bookings`}>{v || ""}</div>;
                      })}
                    </>
                  ))}
                </div>
              </div>
              <div>
                <div className="text-xs uppercase text-muted-foreground tracking-wide mb-2">Top Patient Cities (90d)</div>
                {(branch.geography ?? []).length === 0 && <p className="text-xs text-muted-foreground">No data.</p>}
                <div className="space-y-1">
                  {(branch.geography ?? []).slice(0, 10).map((g: any) => (
                    <div key={g.city} className="text-xs flex justify-between border-b pb-1">
                      <span className="truncate">{g.city}</span>
                      <span className="font-medium">{g.appointments}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <Card className="lg:col-span-2">
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2"><Clock className="h-4 w-4" />Today's Appointments</CardTitle>
          </CardHeader>
          <CardContent>
            {todayQ.isLoading && <div className="space-y-2">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-16 w-full" />)}</div>}
            {!todayQ.isLoading && appts.length === 0 && <p className="text-sm text-muted-foreground text-center py-8">No appointments today.</p>}
            <div className="space-y-2">
              {appts.map((a) => (
                <button
                  key={a.id}
                  onClick={() => setBriefId(a.id)}
                  className="w-full text-left border rounded-lg p-3 hover:bg-slate-50 transition flex items-center gap-3"
                  data-testid={`appt-card-${a.id}`}
                >
                  <div className="text-sm font-mono text-muted-foreground w-12">{fmtTime(a.scheduled_at)}</div>
                  <div className="flex-1 min-w-0">
                    <div className="font-medium truncate">{a.patient_name}</div>
                    <div className="text-xs text-muted-foreground truncate">
                      {a.doctor_name} · {a.chief_complaint || a.reason_text || "—"}
                    </div>
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    <Badge variant="outline" className={STATUS_COLOR[a.status] ?? ""}>{a.status.replace("_", " ")}</Badge>
                    <div className="flex gap-1 flex-wrap justify-end">
                      {a.ai_triage_flag && a.ai_triage_flag !== "routine" && (
                        <Badge variant="outline" className="text-purple-700 border-purple-300 bg-purple-50 text-xs">AI: {a.ai_triage_flag}</Badge>
                      )}
                      <RiskBadge p={a.no_show_probability} />
                      {a.subscription_covered && <Badge variant="outline" className="text-xs">Sub</Badge>}
                    </div>
                  </div>
                  <ChevronRight className="h-4 w-4 text-muted-foreground" />
                </button>
              ))}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2"><Sparkles className="h-4 w-4 text-purple-600" />AI Insights</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div>
              <div className="text-xs uppercase text-muted-foreground tracking-wide mb-2">High No-Show Risk (next 36h)</div>
              {insightsQ.isLoading && <Skeleton className="h-12 w-full" />}
              {!insightsQ.isLoading && (insights.no_show_flags?.length ?? 0) === 0 && (
                <p className="text-xs text-muted-foreground">No flagged appointments.</p>
              )}
              <div className="space-y-1">
                {(insights.no_show_flags ?? []).slice(0, 5).map((f: any) => (
                  <div key={f.id} className="text-xs flex justify-between border-b pb-1">
                    <span className="truncate">{f.patient_name} · {fmtTime(f.scheduled_at)}</span>
                    <span className="text-red-700 font-medium">{Math.round((f.no_show_probability ?? 0) * 100)}%</span>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <div className="text-xs uppercase text-muted-foreground tracking-wide mb-2">Slot Recommendations</div>
              {!insightsQ.isLoading && (insights.slot_recommendations?.length ?? 0) === 0 && (
                <p className="text-xs text-muted-foreground">No pending recommendations.</p>
              )}
              <div className="space-y-1">
                {(insights.slot_recommendations ?? []).slice(0, 4).map((r: any) => (
                  <div key={r.id} className="text-xs border-b pb-1">
                    <div className="flex justify-between">
                      <span className="truncate">Doctor #{r.doctor_id}</span>
                      <span className="text-emerald-700">{r.expected_load_change_pct >= 0 ? "+" : ""}{Math.round(r.expected_load_change_pct)}%</span>
                    </div>
                    <div className="text-muted-foreground truncate">{r.summary}</div>
                  </div>
                ))}
              </div>
            </div>

            {(insights.ai_errors_24h?.length ?? 0) > 0 && (
              <div>
                <div className="text-xs uppercase text-muted-foreground tracking-wide mb-2">AI Errors (24h)</div>
                <div className="space-y-1">
                  {insights.ai_errors_24h.map((e: any) => (
                    <div key={e.function_key} className="text-xs flex justify-between text-red-700">
                      <span>{e.function_key}</span>
                      <span>{e.errors}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <PreBriefDialog appointmentId={briefId} open={briefId != null} onClose={() => setBriefId(null)} />
    </div>
  );
}
