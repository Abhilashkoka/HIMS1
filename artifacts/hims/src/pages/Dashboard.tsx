import { useGetDashboardStats, useGetOpdTrends, useGetRecentActivity, useGetDepartmentStats, useGetDashboardCriticalAlerts, useAcknowledgePathCriticalAlert } from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Users, Stethoscope, Bed, FlaskConical, Calendar, Activity, Clock, AlertTriangle, X, Bell } from "lucide-react";
import { format } from "date-fns";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip, ResponsiveContainer, BarChart, Bar } from "recharts";

export default function Dashboard() {
  const { data: stats, isLoading: statsLoading } = useGetDashboardStats();
  const { data: opdTrends, isLoading: trendsLoading } = useGetOpdTrends();
  const { data: recentActivity, isLoading: activityLoading } = useGetRecentActivity({ limit: 10 });
  const { data: deptStats, isLoading: deptStatsLoading } = useGetDepartmentStats();
  const { data: criticalAlerts } = useGetDashboardCriticalAlerts({ query: { refetchInterval: 30000 } });
  const [dismissedAlerts, setDismissedAlerts] = useState<Set<number>>(new Set());
  const [showAlertPanel, setShowAlertPanel] = useState(false);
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
            <CardTitle>Department Breakdown</CardTitle>
          </CardHeader>
          <CardContent>
            {deptStatsLoading ? (
              <Skeleton className="h-[300px] w-full" />
            ) : (
              <div className="h-[300px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={deptStats || []} layout="vertical" margin={{ top: 0, right: 0, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" horizontal={true} vertical={false} stroke="hsl(var(--border))" />
                    <XAxis type="number" hide />
                    <YAxis 
                      dataKey="departmentName" 
                      type="category" 
                      axisLine={false} 
                      tickLine={false}
                      tick={{ fill: 'hsl(var(--foreground))', fontSize: 12 }}
                      width={100}
                    />
                    <RechartsTooltip 
                      cursor={{fill: 'hsl(var(--muted))'}}
                      contentStyle={{ backgroundColor: 'hsl(var(--card))', borderColor: 'hsl(var(--border))', borderRadius: '8px' }}
                    />
                    <Bar dataKey="opdVisits" name="OPD Visits" fill="hsl(var(--primary))" radius={[0, 4, 4, 0]} />
                    <Bar dataKey="ipdAdmissions" name="IPD Admissions" fill="hsl(var(--accent))" radius={[0, 4, 4, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </CardContent>
        </Card>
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
                    </div>
                    <div className="space-y-1">
                      <p className="text-sm font-medium leading-none">{activity.description}</p>
                      <p className="text-xs text-muted-foreground flex items-center">
                        <Clock className="h-3 w-3 mr-1" />
                        {format(new Date(activity.timestamp), 'MMM d, h:mm a')}
                        {activity.patientName && ` • Patient: ${activity.patientName}`}
                        {activity.doctorName && ` • Dr. ${activity.doctorName}`}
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
