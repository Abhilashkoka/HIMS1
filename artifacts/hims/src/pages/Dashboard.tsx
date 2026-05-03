import { useGetDashboardStats, useGetOpdTrends, useGetRecentActivity, useGetDepartmentStats, useListPathCriticalAlerts } from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Users, Stethoscope, Bed, FlaskConical, Calendar, Activity, Clock, AlertTriangle, Bell, Wrench } from "lucide-react";
import { format } from "date-fns";
import { useLocation } from "wouter";
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip, ResponsiveContainer, BarChart, Bar } from "recharts";
import { useState } from "react";
import { ReportProblemDialog } from "@/components/ReportProblemDialog";

export default function Dashboard() {
  const [reportOpen, setReportOpen] = useState(false);
  const { data: stats, isLoading: statsLoading } = useGetDashboardStats();
  const { data: opdTrends, isLoading: trendsLoading } = useGetOpdTrends();
  const { data: recentActivity, isLoading: activityLoading } = useGetRecentActivity({ limit: 10 });
  const { data: deptStats, isLoading: deptStatsLoading } = useGetDepartmentStats();
  const { data: criticalAlerts } = useListPathCriticalAlerts({ query: { refetchInterval: 30000 } as any });
  const [, navigate] = useLocation();

  const unacknowledgedCount = criticalAlerts?.filter((a: any) => !a.acknowledgedBy).length || 0;

  return (
    <div className="flex-1 space-y-6 p-8">
      <div className="flex items-center justify-between">
        <h2 className="text-3xl font-bold tracking-tight text-foreground">Dashboard</h2>
        <div className="flex items-center gap-4">
          {unacknowledgedCount > 0 && (
            <button
              onClick={() => navigate("/pathology?tab=alerts")}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-red-50 border border-red-200 rounded-full hover:bg-red-100 transition-colors"
            >
              <Bell className="h-3.5 w-3.5 text-red-600" />
              <span className="text-xs font-semibold text-red-700">{unacknowledgedCount} Critical</span>
            </button>
          )}
          <button
            onClick={() => setReportOpen(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-amber-50 border border-amber-200 rounded-full hover:bg-amber-100 transition-colors"
            title="Report a broken equipment or facility issue"
          >
            <Wrench className="h-3.5 w-3.5 text-amber-700" />
            <span className="text-xs font-semibold text-amber-800">Report a Problem</span>
          </button>
          <div className="text-sm text-muted-foreground flex items-center">
            <Calendar className="mr-2 h-4 w-4" />
            {format(new Date(), "EEEE, MMMM d, yyyy")}
          </div>
        </div>
      </div>
      <ReportProblemDialog open={reportOpen} onOpenChange={setReportOpen} />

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
              <button onClick={() => navigate("/pathology")} className="text-xs text-primary hover:underline">View Pathology</button>
            </div>
          </CardHeader>
          <CardContent>
            {deptStatsLoading ? (
              <Skeleton className="h-[300px] w-full" />
            ) : (() => {
              const filtered = (deptStats || [])
                .filter((d: any) => d.opdVisits > 0 || d.ipdAdmissions > 0)
                .sort((a: any, b: any) => (b.opdVisits + b.ipdAdmissions) - (a.opdVisits + a.ipdAdmissions))
                .slice(0, 10)
                .map((d: any) => ({
                  name: d.departmentName,
                  opdVisits: d.opdVisits,
                  ipdAdmissions: d.ipdAdmissions,
                }));
              if (filtered.length === 0) {
                return (
                  <div className="flex items-center justify-center h-[300px] text-sm text-muted-foreground">
                    No department activity recorded yet.
                  </div>
                );
              }
              const chartHeight = Math.max(200, filtered.length * 45 + 20);
              return (
                <div style={{ width: '100%', height: chartHeight }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={filtered}
                      layout="vertical"
                      margin={{ top: 5, right: 20, left: 10, bottom: 5 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" horizontal={true} vertical={false} stroke="hsl(var(--border))" />
                      <XAxis type="number" allowDecimals={false} axisLine={false} tickLine={false} tick={{ fill: 'hsl(var(--muted-foreground))', fontSize: 11 }} />
                      <YAxis 
                        dataKey="name" 
                        type="category" 
                        axisLine={false} 
                        tickLine={false}
                        tick={{ fill: 'hsl(var(--foreground))', fontSize: 11 }}
                        width={120}
                      />
                      <RechartsTooltip 
                        cursor={{fill: 'hsl(var(--muted))'}}
                        contentStyle={{ backgroundColor: 'hsl(var(--card))', borderColor: 'hsl(var(--border))', borderRadius: '8px' }}
                      />
                      <Bar dataKey="opdVisits" name="OPD Visits" fill="hsl(var(--primary))" radius={[0, 4, 4, 0]} barSize={16} />
                      <Bar dataKey="ipdAdmissions" name="IPD Admissions" fill="hsl(var(--accent))" radius={[0, 4, 4, 0]} barSize={16} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              );
            })()}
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
