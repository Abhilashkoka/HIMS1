import { authFetch } from "@/lib/authFetch";
import { useQuery } from "@tanstack/react-query";
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
  PieChart, Pie, Cell, Legend, LineChart, Line, AreaChart, Area,
} from "recharts";
import {
  Users, TrendingDown, DollarSign, FileText, Briefcase,
  GraduationCap, Shield, AlertTriangle, ArrowUp, ArrowDown, Minus,
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";

const COLORS = [
  "#18181b", "#3f3f46", "#71717a", "#a1a1aa", "#d4d4d8",
  "#404040", "#525252", "#737373", "#a3a3a3", "#e5e5e5",
];

const PIE_COLORS = ["#18181b", "#52525b", "#a1a1aa", "#d4d4d8", "#e5e5e5", "#737373"];

function fmt(n: number | string | undefined): string {
  const v = typeof n === "string" ? parseFloat(n) : n ?? 0;
  if (v >= 100000) return `${(v / 100000).toFixed(1)}L`;
  if (v >= 1000) return `${(v / 1000).toFixed(1)}K`;
  return v.toLocaleString("en-IN");
}

function KPI({ label, value, sub, icon: Icon, trend }: {
  label: string; value: string | number; sub?: string;
  icon: React.ElementType; trend?: "up" | "down" | "neutral";
}) {
  return (
    <div className="bg-white border border-zinc-200 rounded-lg p-4">
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs font-medium text-zinc-500 uppercase tracking-wide">{label}</span>
        <Icon className="h-4 w-4 text-zinc-400" />
      </div>
      <div className="flex items-baseline gap-2">
        <span className="text-2xl font-semibold text-zinc-900">{value}</span>
        {trend && (
          <span className={`flex items-center text-xs font-medium ${
            trend === "up" ? "text-emerald-600" : trend === "down" ? "text-red-600" : "text-zinc-500"
          }`}>
            {trend === "up" && <ArrowUp className="h-3 w-3 mr-0.5" />}
            {trend === "down" && <ArrowDown className="h-3 w-3 mr-0.5" />}
            {trend === "neutral" && <Minus className="h-3 w-3 mr-0.5" />}
          </span>
        )}
      </div>
      {sub && <p className="text-xs text-zinc-500 mt-1">{sub}</p>}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-3">
      <h3 className="text-sm font-semibold text-zinc-800 uppercase tracking-wide border-b border-zinc-200 pb-2">{title}</h3>
      {children}
    </div>
  );
}

function ChartCard({ title, children, className = "" }: { title: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={`bg-white border border-zinc-200 rounded-lg p-4 ${className}`}>
      <h4 className="text-xs font-semibold text-zinc-600 uppercase tracking-wide mb-3">{title}</h4>
      {children}
    </div>
  );
}

function EmptyChart({ message }: { message: string }) {
  return (
    <div className="flex items-center justify-center h-48 text-zinc-400 text-sm">
      {message}
    </div>
  );
}

function MiniTable({ headers, rows }: { headers: string[]; rows: (string | number)[][] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b border-zinc-200">
            {headers.map((h) => (
              <th key={h} className="text-left py-2 px-2 font-semibold text-zinc-600 uppercase tracking-wide">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className="border-b border-zinc-100 last:border-0">
              {row.map((cell, j) => (
                <td key={j} className="py-2 px-2 text-zinc-700">{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function AnalyticsTab() {
  const { data, isLoading, isError } = useQuery<any>({
    queryKey: ["hr-analytics"],
    queryFn: async () => {
      const r = await authFetch(`${API}/hr/analytics`);
      if (!r.ok) throw new Error(`Failed: ${r.status}`);
      return r.json();
    },
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-zinc-900" />
      </div>
    );
  }

  if (isError || !data) {
    return <div className="text-center py-20 text-zinc-500">Failed to load analytics data. Please try again.</div>;
  }

  const { headcount, attrition, payroll, leaves, compliance, training, recruitment } = data;

  const compliancePending = compliance?.byStatus?.find((s: any) => s.status === "pending")?.count || 0;
  const complianceOverdue = compliance?.byStatus?.find((s: any) => s.status === "overdue")?.count || 0;
  const complianceCompleted = compliance?.byStatus?.find((s: any) => s.status === "completed")?.count || 0;
  const complianceTotal = compliancePending + complianceOverdue + complianceCompleted;

  const leaveApproved = leaves?.byStatus?.find((s: any) => s.status === "approved")?.count || 0;
  const leavePending = leaves?.byStatus?.find((s: any) => s.status === "pending")?.count || 0;
  const leaveRejected = leaves?.byStatus?.find((s: any) => s.status === "rejected")?.count || 0;

  return (
    <div className="space-y-6">
      {/* KPI Row */}
      <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-3">
        <KPI label="Active Headcount" value={headcount.active} sub={`${headcount.inactive} inactive, ${headcount.total} total`} icon={Users} />
        <KPI label="Attrition Rate" value={`${attrition.rate}%`} sub={`Avg tenure: ${attrition.avgTenureYears} yrs`} icon={TrendingDown} trend={parseFloat(attrition.rate) > 10 ? "down" : "neutral"} />
        <KPI label="Payroll Cost" value={`${fmt(payroll.totalCost)}`} sub={`${payroll.monthlySummary.length} months processed`} icon={DollarSign} />
        <KPI label="Pending Leaves" value={leavePending} sub={`${leaveApproved} approved, ${leaveRejected} rejected`} icon={FileText} />
        <KPI label="Open Positions" value={recruitment.openJobs} sub={`${recruitment.totalPositions} seats, ${recruitment.totalApplicants} applicants`} icon={Briefcase} />
        <KPI label="Compliance" value={complianceTotal > 0 ? `${Math.round((complianceCompleted / complianceTotal) * 100)}%` : "N/A"} sub={`${compliancePending} pending, ${complianceOverdue} overdue`} icon={Shield} trend={complianceOverdue > 0 ? "down" : "neutral"} />
      </div>

      {/* Headcount Section */}
      <Section title="Headcount Analysis">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <ChartCard title="By Department">
            {headcount.byDepartment.length > 0 ? (
              <ResponsiveContainer width="100%" height={220}>
                <BarChart data={headcount.byDepartment} layout="vertical" margin={{ left: 10, right: 20 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e4e4e7" />
                  <XAxis type="number" tick={{ fontSize: 11 }} />
                  <YAxis type="category" dataKey="department" tick={{ fontSize: 11 }} width={100} />
                  <Tooltip contentStyle={{ fontSize: 12, border: "1px solid #e4e4e7" }} />
                  <Bar dataKey="count" fill="#18181b" radius={[0, 2, 2, 0]} />
                </BarChart>
              </ResponsiveContainer>
            ) : <EmptyChart message="No department data" />}
          </ChartCard>

          <ChartCard title="By Employment Type">
            {headcount.byType.length > 0 ? (
              <ResponsiveContainer width="100%" height={220}>
                <PieChart>
                  <Pie data={headcount.byType} dataKey="count" nameKey="type" cx="50%" cy="50%" outerRadius={80} label={({ name, percent }) => `${name} ${(percent * 100).toFixed(0)}%`} labelLine={false}>
                    {headcount.byType.map((_: any, i: number) => <Cell key={i} fill={PIE_COLORS[i % PIE_COLORS.length]} />)}
                  </Pie>
                  <Tooltip contentStyle={{ fontSize: 12, border: "1px solid #e4e4e7" }} />
                </PieChart>
              </ResponsiveContainer>
            ) : <EmptyChart message="No employment type data" />}
          </ChartCard>

          <ChartCard title="By Gender">
            {headcount.byGender.length > 0 ? (
              <ResponsiveContainer width="100%" height={220}>
                <PieChart>
                  <Pie data={headcount.byGender} dataKey="count" nameKey="gender" cx="50%" cy="50%" outerRadius={80} label={({ name, percent }) => `${name} ${(percent * 100).toFixed(0)}%`} labelLine={false}>
                    {headcount.byGender.map((_: any, i: number) => <Cell key={i} fill={PIE_COLORS[i % PIE_COLORS.length]} />)}
                  </Pie>
                  <Tooltip contentStyle={{ fontSize: 12, border: "1px solid #e4e4e7" }} />
                </PieChart>
              </ResponsiveContainer>
            ) : <EmptyChart message="No gender data" />}
          </ChartCard>
        </div>
      </Section>

      {/* Attrition Section */}
      <Section title="Attrition & Workforce Movement">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <ChartCard title="Monthly Joining vs Attrition (12 Months)">
            {(attrition.monthlyJoining.length > 0 || attrition.monthlyAttrition.length > 0) ? (() => {
              const months = new Set<string>();
              attrition.monthlyJoining.forEach((j: any) => months.add(j.month));
              attrition.monthlyAttrition.forEach((a: any) => months.add(a.month));
              const merged = Array.from(months).sort().map((m) => ({
                month: m,
                joined: attrition.monthlyJoining.find((j: any) => j.month === m)?.count || 0,
                left: attrition.monthlyAttrition.find((a: any) => a.month === m)?.count || 0,
              }));
              return (
                <ResponsiveContainer width="100%" height={220}>
                  <BarChart data={merged} margin={{ left: 0, right: 10 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e4e4e7" />
                    <XAxis dataKey="month" tick={{ fontSize: 10 }} />
                    <YAxis tick={{ fontSize: 11 }} allowDecimals={false} />
                    <Tooltip contentStyle={{ fontSize: 12, border: "1px solid #e4e4e7" }} />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                    <Bar dataKey="joined" fill="#18181b" radius={[2, 2, 0, 0]} />
                    <Bar dataKey="left" fill="#a1a1aa" radius={[2, 2, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              );
            })() : <EmptyChart message="No movement data in the last 12 months" />}
          </ChartCard>

          <ChartCard title="Separation Breakdown">
            <div className="grid grid-cols-2 gap-4">
              <div>
                <p className="text-xs text-zinc-500 mb-2 font-medium">By Status</p>
                {attrition.separationStats.length > 0 ? (
                  <MiniTable
                    headers={["Status", "Count"]}
                    rows={attrition.separationStats.map((s: any) => [s.status, s.count])}
                  />
                ) : <p className="text-xs text-zinc-400">No separations</p>}
              </div>
              <div>
                <p className="text-xs text-zinc-500 mb-2 font-medium">By Type</p>
                {attrition.separationByType.length > 0 ? (
                  <MiniTable
                    headers={["Type", "Count"]}
                    rows={attrition.separationByType.map((s: any) => [s.type, s.count])}
                  />
                ) : <p className="text-xs text-zinc-400">No separations</p>}
              </div>
            </div>
          </ChartCard>
        </div>
      </Section>

      {/* Payroll Section */}
      <Section title="Payroll Cost Analysis">
        {payroll.monthlySummary.length > 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <ChartCard title="Monthly Gross vs Net Payroll">
              <ResponsiveContainer width="100%" height={220}>
                <AreaChart data={payroll.monthlySummary} margin={{ left: 10, right: 10 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e4e4e7" />
                  <XAxis dataKey="month" tick={{ fontSize: 10 }} />
                  <YAxis tick={{ fontSize: 11 }} tickFormatter={(v) => fmt(v)} />
                  <Tooltip contentStyle={{ fontSize: 12, border: "1px solid #e4e4e7" }} formatter={(v: any) => fmt(v)} />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                  <Area type="monotone" dataKey="totalGross" name="Gross" stroke="#18181b" fill="#18181b" fillOpacity={0.1} />
                  <Area type="monotone" dataKey="totalNet" name="Net" stroke="#71717a" fill="#71717a" fillOpacity={0.1} />
                </AreaChart>
              </ResponsiveContainer>
            </ChartCard>

            <ChartCard title="Monthly Payroll Summary">
              <MiniTable
                headers={["Month", "Employees", "Gross", "Deductions", "Net", "Status"]}
                rows={payroll.monthlySummary.map((p: any) => [
                  p.month, p.employees || 0, fmt(p.totalGross), fmt(p.totalDeductions), fmt(p.totalNet), p.status,
                ])}
              />
            </ChartCard>
          </div>
        ) : (
          <div className="bg-white border border-zinc-200 rounded-lg p-8 text-center text-zinc-400 text-sm">
            No payroll data available. Process payroll batches to see cost analysis.
          </div>
        )}
      </Section>

      {/* Leave Analysis */}
      <Section title="Leave Analysis">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <ChartCard title="Leave Applications by Status">
            {leaves.byStatus.length > 0 ? (
              <ResponsiveContainer width="100%" height={200}>
                <PieChart>
                  <Pie data={leaves.byStatus} dataKey="count" nameKey="status" cx="50%" cy="50%" outerRadius={70} label={({ name, value }) => `${name}: ${value}`} labelLine={false}>
                    {leaves.byStatus.map((_: any, i: number) => <Cell key={i} fill={PIE_COLORS[i % PIE_COLORS.length]} />)}
                  </Pie>
                  <Tooltip contentStyle={{ fontSize: 12, border: "1px solid #e4e4e7" }} />
                </PieChart>
              </ResponsiveContainer>
            ) : <EmptyChart message="No leave data" />}
          </ChartCard>

          <ChartCard title="Leave Utilization by Type">
            {leaves.byType.length > 0 ? (
              <MiniTable
                headers={["Leave Type", "Applications", "Total Days"]}
                rows={leaves.byType.map((l: any) => [l.type || "Unknown", l.count, l.totalDays])}
              />
            ) : <EmptyChart message="No leave type data" />}
          </ChartCard>
        </div>
      </Section>

      {/* Compliance MIS */}
      <Section title="Compliance MIS">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <ChartCard title="Compliance Status Overview">
            {compliance.byStatus.length > 0 ? (
              <div className="space-y-3">
                <ResponsiveContainer width="100%" height={200}>
                  <BarChart data={compliance.byStatus} margin={{ left: 0, right: 10 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e4e4e7" />
                    <XAxis dataKey="status" tick={{ fontSize: 11 }} />
                    <YAxis tick={{ fontSize: 11 }} allowDecimals={false} />
                    <Tooltip contentStyle={{ fontSize: 12, border: "1px solid #e4e4e7" }} />
                    <Bar dataKey="count" fill="#18181b" radius={[2, 2, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
                {complianceOverdue > 0 && (
                  <div className="flex items-center gap-2 bg-red-50 border border-red-200 rounded px-3 py-2 text-xs text-red-800">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    {complianceOverdue} compliance item{complianceOverdue > 1 ? "s" : ""} overdue -- requires immediate attention
                  </div>
                )}
              </div>
            ) : <EmptyChart message="No compliance data" />}
          </ChartCard>

          <ChartCard title="Compliance by Category">
            {compliance.byType.length > 0 ? (
              <MiniTable
                headers={["Category", "Total", "Pending", "Completed", "Overdue"]}
                rows={compliance.byType.map((c: any) => [c.type, c.total, c.pending, c.completed, c.overdue])}
              />
            ) : <EmptyChart message="No compliance categories" />}
          </ChartCard>
        </div>
      </Section>

      {/* Training & Recruitment Summary */}
      <Section title="Training & Recruitment">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <ChartCard title="Training Programs">
            <div className="grid grid-cols-4 gap-3 text-center">
              {[
                { label: "Total", value: training.total },
                { label: "Upcoming", value: training.upcoming },
                { label: "Ongoing", value: training.ongoing },
                { label: "Completed", value: training.completed },
              ].map((item) => (
                <div key={item.label} className="bg-zinc-50 rounded-lg p-3">
                  <div className="text-xl font-semibold text-zinc-900">{item.value}</div>
                  <div className="text-xs text-zinc-500 mt-1">{item.label}</div>
                </div>
              ))}
            </div>
          </ChartCard>

          <ChartCard title="Recruitment Pipeline">
            <div className="grid grid-cols-3 gap-3 text-center">
              {[
                { label: "Open Positions", value: recruitment.openJobs },
                { label: "Total Seats", value: recruitment.totalPositions },
                { label: "Applicants", value: recruitment.totalApplicants },
              ].map((item) => (
                <div key={item.label} className="bg-zinc-50 rounded-lg p-3">
                  <div className="text-xl font-semibold text-zinc-900">{item.value}</div>
                  <div className="text-xs text-zinc-500 mt-1">{item.label}</div>
                </div>
              ))}
            </div>
          </ChartCard>
        </div>
      </Section>
    </div>
  );
}
