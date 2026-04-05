import { useGetDashboardStats, useGetOpdTrends, useGetRecentActivity, useGetDepartmentStats, useGetDashboardCriticalAlerts, useAcknowledgePathCriticalAlert, useGetPathologyAnalytics } from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Users, Stethoscope, Bed, FlaskConical, Calendar, Activity, Clock, AlertTriangle, X, Bell, TrendingUp, TrendingDown, BarChart3, CheckCircle2, XCircle, TestTubes, DollarSign, Target, ShieldCheck } from "lucide-react";
import { format } from "date-fns";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip, ResponsiveContainer, BarChart, Bar, PieChart, Pie, Cell, Legend } from "recharts";

const DEPT_COLORS: Record<string, string> = {
  Biochemistry: "#10b981",
  Hematology: "#3b82f6",
  Microbiology: "#f59e0b",
  Histopathology: "#8b5cf6",
  Serology: "#14b8a6",
  Cytology: "#ec4899",
  "Clinical Pathology": "#6366f1",
  Immunology: "#f97316",
};

const PIE_COLORS = ["#10b981", "#f59e0b", "#ef4444", "#6b7280"];

export default function Dashboard() {
  const { data: stats, isLoading: statsLoading } = useGetDashboardStats();
  const { data: opdTrends, isLoading: trendsLoading } = useGetOpdTrends();
  const { data: recentActivity, isLoading: activityLoading } = useGetRecentActivity({ limit: 10 });
  const { data: deptStats, isLoading: deptStatsLoading } = useGetDepartmentStats();
  const { data: criticalAlerts } = useGetDashboardCriticalAlerts({ query: { refetchInterval: 30000 } });
  const [dismissedAlerts, setDismissedAlerts] = useState<Set<number>>(new Set());
  const [showAlertPanel, setShowAlertPanel] = useState(false);
  const [analyticsRange, setAnalyticsRange] = useState<string>("daily");
  const { data: pathAnalytics, isLoading: pathLoading } = useGetPathologyAnalytics({ range: analyticsRange as any });
  const qc = useQueryClient();
  const ackMutation = useAcknowledgePathCriticalAlert();

  const activeAlerts = criticalAlerts?.filter((a: any) => !dismissedAlerts.has(a.id)) || [];

  function handleDismiss(id: number) {
    setDismissedAlerts(prev => new Set([...prev, id]));
  }

  function handleAcknowledge(id: number) {
    ackMutation.mutate(
      { id, data: { acknowledgedBy: "Admin" } },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: ["/api/dashboard/critical-alerts"] });
          qc.invalidateQueries({ queryKey: ["/api/pathology/critical-alerts"] });
          handleDismiss(id);
        },
      }
    );
  }

  const pa = pathAnalytics as any;
  const summary = pa?.summary || { totalSamples: 0, pending: 0, completed: 0, rejected: 0 };
  const revenue = pa?.revenue || { totalRevenue: 0, collected: 0, pending: 0, dailyTrend: [] };
  const qcData = pa?.qc || { pass: 0, fail: 0, passPct: 100, trends: [] };
  const rejection = pa?.sampleRejection || { total: 0, rate: 0, reasons: [] };

  return (
    <div className="flex-1 space-y-6 p-8">
      {activeAlerts.length > 0 && (
        <div className="space-y-2">
          {activeAlerts.slice(0, 3).map((alert: any) => (
            <div key={alert.id} className="bg-red-50 border border-red-200 rounded-lg p-3 flex items-start gap-3 animate-in fade-in slide-in-from-top-1 duration-300">
              <div className="h-8 w-8 rounded-full bg-red-100 flex items-center justify-center flex-shrink-0 mt-0.5">
                <AlertTriangle className="h-4 w-4 text-red-600" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-red-800">CRITICAL VALUE ALERT</span>
                  <Badge variant="outline" className="text-[10px] bg-red-100 text-red-700 border-0">
                    {alert.flag === "critical_high" || alert.flag === "HH" ? "Critical High" : "Critical Low"}
                  </Badge>
                </div>
                <p className="text-sm text-red-700 mt-0.5">
                  <span className="font-medium">{alert.testName}</span> -- {alert.parameter}: <span className="font-mono font-semibold">{alert.criticalValue} {alert.unit}</span>
                  {alert.normalRange && <span className="text-red-500 ml-1">(range: {alert.normalRange})</span>}
                </p>
                <p className="text-xs text-red-500 mt-0.5">
                  Patient: {alert.patientName || "Unknown"} | Doctor: {alert.doctorName || "Not assigned"} | {format(new Date(alert.sentAt), "MMM d, h:mm a")}
                  {alert.smsStatus === "not_configured" && <span className="ml-2">[SMS: not configured]</span>}
                  {alert.smsStatus === "sent" && <span className="ml-2 text-emerald-600">[SMS sent]</span>}
                </p>
              </div>
              <div className="flex items-center gap-1 flex-shrink-0">
                <Button size="sm" variant="outline" className="h-7 text-xs border-red-200 text-red-700 hover:bg-red-100" onClick={() => handleAcknowledge(alert.id)}>
                  Acknowledge
                </Button>
                <button className="p-1 hover:bg-red-100 rounded" onClick={() => handleDismiss(alert.id)}>
                  <X className="h-3.5 w-3.5 text-red-400" />
                </button>
              </div>
            </div>
          ))}
          {activeAlerts.length > 3 && (
            <button
              className="text-xs text-red-600 hover:underline pl-11"
              onClick={() => setShowAlertPanel(!showAlertPanel)}
            >
              {showAlertPanel ? "Hide" : `Show ${activeAlerts.length - 3} more critical alerts`}
            </button>
          )}
          {showAlertPanel && activeAlerts.slice(3).map((alert: any) => (
            <div key={alert.id} className="bg-red-50 border border-red-200 rounded-lg p-3 flex items-start gap-3">
              <div className="h-8 w-8 rounded-full bg-red-100 flex items-center justify-center flex-shrink-0 mt-0.5">
                <AlertTriangle className="h-4 w-4 text-red-600" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm text-red-700">
                  <span className="font-medium">{alert.testName}</span> -- {alert.parameter}: <span className="font-mono font-semibold">{alert.criticalValue} {alert.unit}</span>
                  | Patient: {alert.patientName || "Unknown"}
                </p>
              </div>
              <div className="flex items-center gap-1 flex-shrink-0">
                <Button size="sm" variant="outline" className="h-7 text-xs border-red-200 text-red-700 hover:bg-red-100" onClick={() => handleAcknowledge(alert.id)}>
                  Acknowledge
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="flex items-center justify-between">
        <h2 className="text-3xl font-bold tracking-tight text-foreground">Dashboard</h2>
        <div className="flex items-center gap-4">
          {criticalAlerts && criticalAlerts.length > 0 && (
            <div className="flex items-center gap-1.5 px-3 py-1.5 bg-red-50 border border-red-200 rounded-full">
              <Bell className="h-3.5 w-3.5 text-red-600" />
              <span className="text-xs font-semibold text-red-700">{criticalAlerts.length} Critical</span>
            </div>
          )}
          <div className="text-sm text-muted-foreground flex items-center">
            <Calendar className="mr-2 h-4 w-4" />
            {format(new Date(), "EEEE, MMMM d, yyyy")}
          </div>
        </div>
      </div>

      {statsLoading ? (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-32 w-full" />
          ))}
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">Total Patients</CardTitle>
              <Users className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">{stats?.totalPatients || 0}</div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">OPD Visits Today</CardTitle>
              <Stethoscope className="h-4 w-4 text-primary" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">{stats?.opdVisitsToday || 0}</div>
              <p className="text-xs text-muted-foreground mt-1">
                {stats?.queueWaiting || 0} waiting
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">Bed Occupancy</CardTitle>
              <Bed className="h-4 w-4 text-accent" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">
                {stats ? stats.totalBeds - stats.availableBeds : 0} / {stats?.totalBeds || 0}
              </div>
              <p className="text-xs text-muted-foreground mt-1">
                {stats?.availableBeds || 0} beds available
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">Pending Labs</CardTitle>
              <FlaskConical className="h-4 w-4 text-warning" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">{stats?.pendingLabReports || 0}</div>
            </CardContent>
          </Card>
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-7">
        <Card className="col-span-4">
          <CardHeader>
            <CardTitle>OPD Trends (Last 7 Days)</CardTitle>
          </CardHeader>
          <CardContent className="pl-2">
            {trendsLoading ? (
              <Skeleton className="h-[300px] w-full" />
            ) : (
              <div className="h-[300px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={opdTrends || []} margin={{ top: 10, right: 30, left: 0, bottom: 0 }}>
                    <defs>
                      <linearGradient id="colorCount" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="hsl(var(--primary))" stopOpacity={0.3} />
                        <stop offset="95%" stopColor="hsl(var(--primary))" stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                    <XAxis 
                      dataKey="date" 
                      tickFormatter={(val) => format(new Date(val), 'MMM d')} 
                      axisLine={false}
                      tickLine={false}
                      tick={{ fill: 'hsl(var(--muted-foreground))', fontSize: 12 }}
                      dy={10}
                    />
                    <YAxis 
                      axisLine={false}
                      tickLine={false}
                      tick={{ fill: 'hsl(var(--muted-foreground))', fontSize: 12 }}
                    />
                    <RechartsTooltip 
                      contentStyle={{ backgroundColor: 'hsl(var(--card))', borderColor: 'hsl(var(--border))', borderRadius: '8px' }}
                      itemStyle={{ color: 'hsl(var(--foreground))' }}
                      labelStyle={{ color: 'hsl(var(--muted-foreground))' }}
                      labelFormatter={(val) => format(new Date(val), 'MMM d, yyyy')}
                    />
                    <Area type="monotone" dataKey="count" stroke="hsl(var(--primary))" strokeWidth={2} fillOpacity={1} fill="url(#colorCount)" />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            )}
          </CardContent>
        </Card>
        
        <Card className="col-span-3">
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle>Department Breakdown</CardTitle>
              <a href="/pathology" className="text-xs text-primary hover:underline">View Pathology</a>
            </div>
          </CardHeader>
          <CardContent>
            {deptStatsLoading || pathLoading ? (
              <Skeleton className="h-[300px] w-full" />
            ) : (
              <div className="h-[300px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={[
                      ...(deptStats || []).map((d: any) => ({
                        name: d.departmentName,
                        opdVisits: d.opdVisits,
                        ipdAdmissions: d.ipdAdmissions,
                        labTests: (pa?.departmentVolume || []).find((dv: any) => dv.department === d.departmentName)?.count || 0,
                      })),
                      ...(pa?.departmentVolume || [])
                        .filter((dv: any) => !(deptStats || []).some((d: any) => d.departmentName === dv.department))
                        .map((dv: any) => ({
                          name: dv.department,
                          opdVisits: 0,
                          ipdAdmissions: 0,
                          labTests: dv.count,
                        })),
                    ]}
                    layout="vertical"
                    margin={{ top: 0, right: 0, left: 0, bottom: 0 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" horizontal={true} vertical={false} stroke="hsl(var(--border))" />
                    <XAxis type="number" hide />
                    <YAxis 
                      dataKey="name" 
                      type="category" 
                      axisLine={false} 
                      tickLine={false}
                      tick={{ fill: 'hsl(var(--foreground))', fontSize: 11 }}
                      width={100}
                    />
                    <RechartsTooltip 
                      cursor={{fill: 'hsl(var(--muted))'}}
                      contentStyle={{ backgroundColor: 'hsl(var(--card))', borderColor: 'hsl(var(--border))', borderRadius: '8px' }}
                    />
                    <Bar dataKey="opdVisits" name="OPD Visits" fill="hsl(var(--primary))" radius={[0, 4, 4, 0]} />
                    <Bar dataKey="ipdAdmissions" name="IPD Admissions" fill="hsl(var(--accent))" radius={[0, 4, 4, 0]} />
                    <Bar dataKey="labTests" name="Lab Tests" fill="#10b981" radius={[0, 4, 4, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="border-t pt-6">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <FlaskConical className="h-5 w-5 text-primary" />
            <h3 className="text-xl font-bold">Pathology Analytics</h3>
          </div>
          <div className="flex gap-1 bg-muted rounded-lg p-0.5">
            {(["daily", "weekly", "monthly"] as const).map((r) => (
              <button
                key={r}
                onClick={() => setAnalyticsRange(r)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${analyticsRange === r ? "bg-white shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground"}`}
              >
                {r.charAt(0).toUpperCase() + r.slice(1)}
              </button>
            ))}
          </div>
        </div>

        {pathLoading ? (
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
            {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-28 w-full" />)}
          </div>
        ) : (
          <>
            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4 mb-4">
              <Card className="border-l-4 border-l-blue-500">
                <CardContent className="p-4">
                  <div className="flex items-center justify-between">
                    <p className="text-[10px] text-muted-foreground uppercase tracking-wider">Samples Received</p>
                    <TestTubes className="h-4 w-4 text-blue-500" />
                  </div>
                  <p className="text-2xl font-bold mt-1">{summary.totalSamples}</p>
                  <div className="flex gap-3 mt-1">
                    <span className="text-[10px] text-amber-600">{summary.pending} pending</span>
                    <span className="text-[10px] text-emerald-600">{summary.completed} done</span>
                    <span className="text-[10px] text-red-600">{summary.rejected} rejected</span>
                  </div>
                </CardContent>
              </Card>
              <Card className="border-l-4 border-l-emerald-500">
                <CardContent className="p-4">
                  <div className="flex items-center justify-between">
                    <p className="text-[10px] text-muted-foreground uppercase tracking-wider">Revenue Collected</p>
                    <DollarSign className="h-4 w-4 text-emerald-500" />
                  </div>
                  <p className="text-2xl font-bold mt-1 text-emerald-600">{revenue.collected.toLocaleString("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 0 })}</p>
                  <div className="flex gap-3 mt-1">
                    <span className="text-[10px] text-muted-foreground">Total: {revenue.totalRevenue.toLocaleString("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 0 })}</span>
                    {revenue.pending > 0 && <span className="text-[10px] text-amber-600">Pending: {revenue.pending.toLocaleString("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 0 })}</span>}
                  </div>
                </CardContent>
              </Card>
              <Card className="border-l-4 border-l-indigo-500">
                <CardContent className="p-4">
                  <div className="flex items-center justify-between">
                    <p className="text-[10px] text-muted-foreground uppercase tracking-wider">QC Pass Rate</p>
                    <ShieldCheck className="h-4 w-4 text-indigo-500" />
                  </div>
                  <p className={`text-2xl font-bold mt-1 ${qcData.passPct >= 90 ? "text-emerald-600" : qcData.passPct >= 70 ? "text-amber-600" : "text-red-600"}`}>{qcData.passPct}%</p>
                  <div className="flex gap-3 mt-1">
                    <span className="text-[10px] text-emerald-600">{qcData.pass} passed</span>
                    <span className="text-[10px] text-red-600">{qcData.fail} failed</span>
                  </div>
                </CardContent>
              </Card>
              <Card className="border-l-4 border-l-red-500">
                <CardContent className="p-4">
                  <div className="flex items-center justify-between">
                    <p className="text-[10px] text-muted-foreground uppercase tracking-wider">Sample Rejection Rate</p>
                    <XCircle className="h-4 w-4 text-red-500" />
                  </div>
                  <p className={`text-2xl font-bold mt-1 ${rejection.rate <= 2 ? "text-emerald-600" : rejection.rate <= 5 ? "text-amber-600" : "text-red-600"}`}>{rejection.rate}%</p>
                  <p className="text-[10px] text-muted-foreground mt-1">{rejection.total} rejected of {summary.totalSamples} total</p>
                </CardContent>
              </Card>
            </div>

            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3 mb-4">
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">Sample Trends (7 Days)</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="h-[220px] w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={pa?.dailySampleTrend || []} margin={{ top: 5, right: 5, left: -10, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                        <XAxis dataKey="date" tickFormatter={(v) => format(new Date(v), "MMM d")} axisLine={false} tickLine={false} tick={{ fontSize: 10 }} />
                        <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 10 }} />
                        <RechartsTooltip contentStyle={{ backgroundColor: 'hsl(var(--card))', borderColor: 'hsl(var(--border))', borderRadius: '8px', fontSize: 12 }} />
                        <Bar dataKey="received" name="Received" fill="#3b82f6" radius={[3, 3, 0, 0]} />
                        <Bar dataKey="completed" name="Completed" fill="#10b981" radius={[3, 3, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">Revenue Trend (7 Days)</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="h-[220px] w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={revenue.dailyTrend || []} margin={{ top: 5, right: 5, left: -10, bottom: 0 }}>
                        <defs>
                          <linearGradient id="colorRevenue" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="#10b981" stopOpacity={0.3} />
                            <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                        <XAxis dataKey="date" tickFormatter={(v) => format(new Date(v), "MMM d")} axisLine={false} tickLine={false} tick={{ fontSize: 10 }} />
                        <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 10 }} />
                        <RechartsTooltip contentStyle={{ backgroundColor: 'hsl(var(--card))', borderColor: 'hsl(var(--border))', borderRadius: '8px', fontSize: 12 }} />
                        <Area type="monotone" dataKey="collected" name="Collected" stroke="#10b981" strokeWidth={2} fillOpacity={1} fill="url(#colorRevenue)" />
                        <Area type="monotone" dataKey="total" name="Billed" stroke="#6366f1" strokeWidth={1.5} fillOpacity={0} strokeDasharray="4 4" />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">QC Pass/Fail Trend (7 Days)</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="h-[220px] w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={qcData.trends || []} margin={{ top: 5, right: 5, left: -10, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                        <XAxis dataKey="date" tickFormatter={(v) => format(new Date(v), "MMM d")} axisLine={false} tickLine={false} tick={{ fontSize: 10 }} />
                        <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 10 }} />
                        <RechartsTooltip contentStyle={{ backgroundColor: 'hsl(var(--card))', borderColor: 'hsl(var(--border))', borderRadius: '8px', fontSize: 12 }} />
                        <Bar dataKey="pass" name="Pass" fill="#10b981" radius={[3, 3, 0, 0]} stackId="qc" />
                        <Bar dataKey="fail" name="Fail" fill="#ef4444" radius={[3, 3, 0, 0]} stackId="qc" />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </CardContent>
              </Card>
            </div>

            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3 mb-4">
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">TAT Compliance by Department</CardTitle>
                </CardHeader>
                <CardContent>
                  {(pa?.tatCompliance || []).length === 0 ? (
                    <p className="text-sm text-muted-foreground text-center py-8">No data available</p>
                  ) : (
                    <div className="space-y-3">
                      {(pa?.tatCompliance || []).map((dept: any, i: number) => (
                        <div key={i}>
                          <div className="flex items-center justify-between mb-1">
                            <span className="text-xs font-medium">{dept.department}</span>
                            <span className={`text-xs font-bold ${dept.compliancePct >= 90 ? "text-emerald-600" : dept.compliancePct >= 70 ? "text-amber-600" : "text-red-600"}`}>{dept.compliancePct}%</span>
                          </div>
                          <div className="h-2 w-full bg-gray-100 rounded-full overflow-hidden">
                            <div
                              className={`h-full rounded-full transition-all ${dept.compliancePct >= 90 ? "bg-emerald-500" : dept.compliancePct >= 70 ? "bg-amber-500" : "bg-red-500"}`}
                              style={{ width: `${dept.compliancePct}%` }}
                            />
                          </div>
                          <p className="text-[9px] text-muted-foreground mt-0.5">{dept.compliant}/{dept.total} within target</p>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">Most Ordered Tests</CardTitle>
                </CardHeader>
                <CardContent>
                  {(pa?.testVolume || []).length === 0 ? (
                    <p className="text-sm text-muted-foreground text-center py-8">No data available</p>
                  ) : (
                    <div className="space-y-2 max-h-[250px] overflow-y-auto">
                      {(pa?.testVolume || []).slice(0, 10).map((test: any, i: number) => {
                        const maxCount = Math.max(...(pa?.testVolume || []).map((t: any) => t.count));
                        return (
                          <div key={i} className="flex items-center gap-2">
                            <span className="text-xs text-muted-foreground w-4 text-right">{i + 1}.</span>
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center justify-between">
                                <span className="text-xs font-medium truncate">{test.testName}</span>
                                <span className="text-xs font-bold ml-2">{test.count}</span>
                              </div>
                              <div className="h-1.5 w-full bg-gray-100 rounded-full overflow-hidden mt-0.5">
                                <div
                                  className="h-full rounded-full bg-blue-500"
                                  style={{ width: `${(test.count / maxCount) * 100}%`, backgroundColor: DEPT_COLORS[test.department] || "#6366f1" }}
                                />
                              </div>
                              <span className="text-[9px] text-muted-foreground">{test.department}</span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">Sample Rejection Reasons</CardTitle>
                </CardHeader>
                <CardContent>
                  {rejection.reasons.length === 0 ? (
                    <div className="text-center py-8">
                      <CheckCircle2 className="h-8 w-8 mx-auto mb-2 text-emerald-500 opacity-40" />
                      <p className="text-sm text-muted-foreground">No rejections</p>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {rejection.reasons.map((r: any, i: number) => (
                        <div key={i} className="flex items-center justify-between p-2 rounded bg-red-50/50 border border-red-100">
                          <span className="text-xs">{r.reason}</span>
                          <Badge variant="outline" className="text-[10px] bg-red-100 text-red-700 border-0">{r.count}</Badge>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>

            <div className="grid gap-4 md:grid-cols-2 mb-4">
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">Lab Volume by Department</CardTitle>
                </CardHeader>
                <CardContent>
                  {(pa?.departmentVolume || []).length === 0 ? (
                    <p className="text-sm text-muted-foreground text-center py-8">No data available</p>
                  ) : (
                    <div className="h-[220px] w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <PieChart>
                          <Pie
                            data={(pa?.departmentVolume || []).map((d: any) => ({ name: d.department, value: d.count }))}
                            cx="50%"
                            cy="50%"
                            innerRadius={50}
                            outerRadius={80}
                            paddingAngle={2}
                            dataKey="value"
                          >
                            {(pa?.departmentVolume || []).map((d: any, i: number) => (
                              <Cell key={i} fill={DEPT_COLORS[d.department] || Object.values(DEPT_COLORS)[i % Object.values(DEPT_COLORS).length]} />
                            ))}
                          </Pie>
                          <RechartsTooltip contentStyle={{ backgroundColor: 'hsl(var(--card))', borderColor: 'hsl(var(--border))', borderRadius: '8px', fontSize: 12 }} />
                          <Legend wrapperStyle={{ fontSize: 11 }} />
                        </PieChart>
                      </ResponsiveContainer>
                    </div>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="text-sm">{analyticsRange === "monthly" ? "Monthly" : analyticsRange === "weekly" ? "Weekly" : "Daily"} Summary</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="space-y-3">
                    <div className="flex items-center justify-between p-3 rounded-lg bg-blue-50 border border-blue-100">
                      <div className="flex items-center gap-2">
                        <TestTubes className="h-4 w-4 text-blue-600" />
                        <span className="text-sm font-medium text-blue-800">Samples Received</span>
                      </div>
                      <span className="text-lg font-bold text-blue-700">{summary.totalSamples}</span>
                    </div>
                    <div className="flex items-center justify-between p-3 rounded-lg bg-amber-50 border border-amber-100">
                      <div className="flex items-center gap-2">
                        <Clock className="h-4 w-4 text-amber-600" />
                        <span className="text-sm font-medium text-amber-800">Pending</span>
                      </div>
                      <span className="text-lg font-bold text-amber-700">{summary.pending}</span>
                    </div>
                    <div className="flex items-center justify-between p-3 rounded-lg bg-emerald-50 border border-emerald-100">
                      <div className="flex items-center gap-2">
                        <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                        <span className="text-sm font-medium text-emerald-800">Completed</span>
                      </div>
                      <span className="text-lg font-bold text-emerald-700">{summary.completed}</span>
                    </div>
                    <div className="flex items-center justify-between p-3 rounded-lg bg-red-50 border border-red-100">
                      <div className="flex items-center gap-2">
                        <XCircle className="h-4 w-4 text-red-600" />
                        <span className="text-sm font-medium text-red-800">Rejected</span>
                      </div>
                      <span className="text-lg font-bold text-red-700">{summary.rejected}</span>
                    </div>
                  </div>
                </CardContent>
              </Card>
            </div>
          </>
        )}
      </div>

      <div className="grid gap-4 md:grid-cols-1 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Recent Activity</CardTitle>
          </CardHeader>
          <CardContent>
            {activityLoading ? (
              <div className="space-y-4">
                {Array.from({ length: 5 }).map((_, i) => (
                  <Skeleton key={i} className="h-12 w-full" />
                ))}
              </div>
            ) : (
              <div className="space-y-8">
                {recentActivity?.map((activity) => (
                  <div key={activity.id} className="flex items-start">
                    <div className="flex h-9 w-9 items-center justify-center rounded-full border bg-background mr-4">
                      {activity.type === 'patient_registered' && <Users className="h-4 w-4 text-primary" />}
                      {activity.type === 'opd_visit' && <Stethoscope className="h-4 w-4 text-accent" />}
                      {activity.type === 'ipd_admission' && <Bed className="h-4 w-4 text-success" />}
                      {activity.type === 'lab_report' && <FlaskConical className="h-4 w-4 text-warning" />}
                      {activity.type === 'appointment' && <Calendar className="h-4 w-4 text-primary" />}
                      {activity.type === 'tat_breach' && <AlertTriangle className="h-4 w-4 text-red-500" />}
                    </div>
                    <div className="space-y-1">
                      <p className="text-sm font-medium leading-none">{activity.description}</p>
                      <p className="text-xs text-muted-foreground flex items-center">
                        <Clock className="h-3 w-3 mr-1" />
                        {format(new Date(activity.timestamp), 'MMM d, h:mm a')}
                        {activity.patientName && ` | Patient: ${activity.patientName}`}
                        {activity.doctorName && ` | Dr. ${activity.doctorName}`}
                      </p>
                    </div>
                  </div>
                ))}
                {!recentActivity?.length && (
                  <p className="text-sm text-muted-foreground text-center py-4">No recent activity.</p>
                )}
              </div>
            )}
          </CardContent>
        </Card>
        
        <Card className="bg-primary/5 border-primary/20">
          <CardHeader>
            <CardTitle className="text-primary flex items-center">
              <Activity className="h-5 w-5 mr-2" />
              Live Queue Status
            </CardTitle>
          </CardHeader>
          <CardContent>
             <div className="flex flex-col items-center justify-center h-[300px] text-center space-y-4">
                <div className="h-24 w-24 rounded-full bg-white flex items-center justify-center shadow-sm border border-primary/20">
                  <span className="text-4xl font-bold text-primary">{stats?.queueWaiting || 0}</span>
                </div>
                <div>
                  <h3 className="text-lg font-medium text-foreground">Patients Waiting</h3>
                  <p className="text-sm text-muted-foreground mt-1">Average wait time: {stats?.averageWaitTime || 0} mins</p>
                </div>
             </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
