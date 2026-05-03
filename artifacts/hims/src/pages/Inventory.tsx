import { authFetch } from "@/lib/authFetch";
import { useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import {
  Package, LayoutDashboard, Box, Truck, FileText, ClipboardList,
  ReceiptText, BookOpen, ArrowLeftRight, Trash2, BarChart3,
  Plus, Search, AlertTriangle, TrendingUp, TrendingDown,
  IndianRupee, ChevronRight, CheckCircle, XCircle, Clock, Eye,
  Upload, Download, Filter, Star, ArrowLeft, Link, FileCheck, Activity,
  X, Printer, Bell, ShieldAlert, FileSpreadsheet, ScanLine, Handshake, ClipboardCheck,
  Calendar, QrCode, Wrench, Settings, Monitor, Thermometer, RotateCcw, Building2, Brain, Sparkles,
} from "lucide-react";
import { BarcodeScanner } from "@/components/BarcodeScanner";
import QrTemplatesTab from "@/components/inventory/QrTemplateDesigner";
import PortalUsersPanel from "@/components/inventory/PortalUsersPanel";
import GrnQrScanner from "@/components/inventory/GrnQrScanner";
import AiSettingsPanel from "@/components/inventory/AiSettingsPanel";
import AiInsightsPanel from "@/components/inventory/AiInsightsPanel";
import ExcelJS from "exceljs";
import { saveAs } from "file-saver";
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import {
  BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, PieChart, Pie, Cell,
  LineChart, Line, Area, AreaChart, CartesianGrid, ReferenceLine,
} from "recharts";

const API = import.meta.env.VITE_API_URL || "/api";
const narcAuthHeaders = () => {
  const token = localStorage.getItem("hims_access_token") || "";
  return { "Content-Type": "application/json", Authorization: `Bearer ${token}` };
};

function useFetch<T>(key: readonly unknown[], url: string) {
  return useQuery<T>({ queryKey: key as unknown[], queryFn: () => authFetch(`${API}${url}`).then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }) });
}
function useAuthFetch<T>(key: readonly unknown[], url: string) {
  return useQuery<T>({ queryKey: key as unknown[], queryFn: () => authFetch(`${API}${url}`, { headers: { Authorization: `Bearer ${localStorage.getItem("hims_access_token") || ""}` } }).then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }) });
}

const COLORS = ["#2563eb", "#16a34a", "#d97706", "#dc2626", "#7c3aed", "#0891b2", "#ea580c", "#4f46e5"];
const fmtCurrency = (v: string | number) => {
  const n = typeof v === "string" ? parseFloat(v) : v;
  if (n >= 10000000) return `${(n / 10000000).toFixed(2)} Cr`;
  if (n >= 100000) return `${(n / 100000).toFixed(2)} L`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return n.toFixed(2);
};

const tabs = [
  { value: "dashboard", label: "Dashboard", icon: <LayoutDashboard className="h-3.5 w-3.5 mr-1" /> },
  { value: "items", label: "Item Master", icon: <Box className="h-3.5 w-3.5 mr-1" /> },
  { value: "vendors", label: "Vendors", icon: <Truck className="h-3.5 w-3.5 mr-1" /> },
  { value: "indents", label: "Indents", icon: <FileText className="h-3.5 w-3.5 mr-1" /> },
  { value: "po", label: "Purchase Orders", icon: <ClipboardList className="h-3.5 w-3.5 mr-1" /> },
  { value: "grn", label: "GRN", icon: <ReceiptText className="h-3.5 w-3.5 mr-1" /> },
  { value: "stock", label: "Stock Ledger", icon: <BookOpen className="h-3.5 w-3.5 mr-1" /> },
  { value: "transfers", label: "Transfers", icon: <ArrowLeftRight className="h-3.5 w-3.5 mr-1" /> },
  { value: "disposal", label: "Disposal", icon: <Trash2 className="h-3.5 w-3.5 mr-1" /> },
  { value: "procurement", label: "Procurement", icon: <Handshake className="h-3.5 w-3.5 mr-1" /> },
  { value: "stockcount", label: "Stock Count", icon: <ClipboardCheck className="h-3.5 w-3.5 mr-1" /> },
  { value: "forecasting", label: "Forecasting", icon: <TrendingUp className="h-3.5 w-3.5 mr-1" /> },
  { value: "assets", label: "Assets", icon: <Monitor className="h-3.5 w-3.5 mr-1" /> },
  { value: "consignment", label: "Consignment", icon: <Package className="h-3.5 w-3.5 mr-1" /> },
  { value: "drugregister", label: "Drug Register", icon: <ShieldAlert className="h-3.5 w-3.5 mr-1" /> },
  { value: "coldchain", label: "Cold Chain", icon: <Thermometer className="h-3.5 w-3.5 mr-1" /> },
  { value: "recalls", label: "Recalls", icon: <RotateCcw className="h-3.5 w-3.5 mr-1" /> },
  { value: "qrtemplates", label: "QR Templates", icon: <QrCode className="h-3.5 w-3.5 mr-1" /> },
  { value: "reports", label: "Reports", icon: <BarChart3 className="h-3.5 w-3.5 mr-1" /> },
  { value: "ai-insights", label: "AI Insights", icon: <Sparkles className="h-3.5 w-3.5 mr-1" /> },
  { value: "ai-settings", label: "AI Settings", icon: <Brain className="h-3.5 w-3.5 mr-1" /> },
];

function StatCard({ label, value, icon, variant }: { label: string; value: string | number; icon: React.ReactNode; variant?: string }) {
  return (
    <div className={`rounded-lg border p-4 ${variant === "warning" ? "border-amber-300 bg-amber-50" : variant === "danger" ? "border-red-300 bg-red-50" : "bg-white"}`}>
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">{label}</span>
        {icon}
      </div>
      <p className="text-2xl font-bold">{value}</p>
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, string> = {
    draft: "bg-gray-100 text-gray-700", submitted: "bg-blue-100 text-blue-700",
    approved: "bg-green-100 text-green-700", rejected: "bg-red-100 text-red-700",
    complete: "bg-emerald-100 text-emerald-700", partial: "bg-amber-100 text-amber-700",
    pending: "bg-yellow-100 text-yellow-700", issued: "bg-indigo-100 text-indigo-700",
    requested: "bg-sky-100 text-sky-700", cancelled: "bg-gray-200 text-gray-600",
  };
  return <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${map[status] || "bg-gray-100 text-gray-700"}`}>{status}</span>;
}

// ────────── Dashboard Tab ──────────
const ROLE_DASH_LABELS: Record<string, string> = {
  org_admin: "Organisation Overview",
  branch_admin: "Branch Administration",
  branch_manager: "Branch Manager",
  store_keeper: "Store Operations",
  auditor: "Audit & Compliance",
};

function SectionHeader({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div className="flex items-center justify-between mb-3">
      <h3 className="text-sm font-semibold">{title}</h3>
      {subtitle && <span className="text-[10px] text-muted-foreground">{subtitle}</span>}
    </div>
  );
}

function MiniTable({ columns, rows, emptyMsg }: { columns: { key: string; label: string; align?: string; render?: (v: any, row: any) => React.ReactNode }[]; rows: any[]; emptyMsg?: string }) {
  return (
    <div className="border rounded-lg overflow-hidden">
      <table className="w-full text-sm">
        <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
          {columns.map(c => <th key={c.key} className={`p-2.5 ${c.align === "right" ? "text-right" : ""}`}>{c.label}</th>)}
        </tr></thead>
        <tbody>
          {rows.map((row, idx) => (
            <tr key={idx} className="border-b last:border-0 hover:bg-muted/20">
              {columns.map(c => (
                <td key={c.key} className={`p-2.5 text-xs ${c.align === "right" ? "text-right" : ""}`}>
                  {c.render ? c.render(row[c.key], row) : (row[c.key] ?? "-")}
                </td>
              ))}
            </tr>
          ))}
          {rows.length === 0 && <tr><td colSpan={columns.length} className="p-4 text-center text-muted-foreground text-xs">{emptyMsg || "No data"}</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

function ExpiryAlertsPanel({ alerts }: { alerts: any[] }) {
  if (!alerts || alerts.length === 0) return null;
  const sevColors: Record<string, string> = { expired: "bg-red-100 text-red-800", critical: "bg-red-50 text-red-700", warning: "bg-orange-50 text-orange-700", caution: "bg-amber-50 text-amber-700" };
  return (
    <div className="border border-red-200 rounded-lg p-4 bg-red-50/20">
      <SectionHeader title="Expiry Alerts" subtitle={`${alerts.length} items requiring attention`} />
      <MiniTable
        columns={[
          { key: "item_name", label: "Item", render: (v, r) => <span className="font-medium">{v} <span className="text-muted-foreground font-mono">({r.item_code})</span></span> },
          { key: "batch_no", label: "Batch" },
          { key: "expiry_date", label: "Expiry" },
          { key: "current_qty", label: "Qty", align: "right" },
          { key: "value", label: "Value", align: "right", render: (v) => <span className="text-red-700">Rs {parseFloat(v || "0").toLocaleString()}</span> },
          { key: "branch_name", label: "Branch" },
          { key: "severity", label: "Risk", render: (v) => <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${sevColors[v] || ""}`}>{v}</span> },
        ]}
        rows={alerts}
      />
    </div>
  );
}

function LowStockPanel({ items }: { items: any[] }) {
  if (!items || items.length === 0) return null;
  return (
    <div className="border border-amber-200 rounded-lg p-4 bg-amber-50/20">
      <SectionHeader title="Below Reorder Level" subtitle={`${items.length} items`} />
      <MiniTable
        columns={[
          { key: "item_name", label: "Item", render: (v, r) => <span className="font-medium">{v} <span className="text-muted-foreground font-mono">({r.item_code})</span></span> },
          { key: "current_qty", label: "Current", align: "right", render: (v) => <span className="text-amber-700 font-bold">{v}</span> },
          { key: "reorder_level", label: "Reorder Lvl", align: "right" },
          { key: "branch_name", label: "Branch" },
        ]}
        rows={items}
      />
    </div>
  );
}

function DashboardTab() {
  const { user } = useAuth();
  const userRole = user?.role || "store_keeper";
  const userBranch = user?.branchId;
  const dashRole = (userRole === "org_admin" || userRole === "branch_admin" || userRole === "branch_manager" || userRole === "store_keeper" || userRole === "auditor") ? userRole : "store_keeper";

  const branchParam = userBranch ? `&branchId=${userBranch}` : "";
  const { data: rd, isError: rdErr } = useFetch<any>(["inv-dash-role", dashRole, userBranch], `/inventory/dashboard/role?role=${dashRole}${branchParam}`);
  const { data: d, isError: dErr } = useFetch<any>(["inv-dashboard"], "/inventory/dashboard");

  if (rdErr || dErr) return <div className="text-center py-12 text-red-500">Failed to load dashboard data. Please refresh to try again.</div>;
  if (!rd || !d) return <div className="text-center py-12 text-muted-foreground">Loading dashboard...</div>;

  const catData = (d.categoryBreakdown || []).map((c: any) => ({ name: c.categoryName, value: c.itemCount }));
  const typeData = (d.stockByType || []).map((t: any) => ({ name: t.itemType, value: parseFloat(t.totalValue), qty: t.totalQty }));

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-base font-semibold">{ROLE_DASH_LABELS[dashRole] || "Inventory Dashboard"}</h2>
          <p className="text-xs text-muted-foreground mt-0.5">{user?.fullName || user?.username} -- {new Date().toLocaleDateString("en-IN", { weekday: "long", year: "numeric", month: "long", day: "numeric" })}</p>
        </div>
        <div className="text-right text-xs text-muted-foreground">
          <span className="px-2 py-1 rounded bg-muted text-foreground font-medium">{dashRole.replace(/_/g, " ").toUpperCase()}</span>
        </div>
      </div>

      {/* ── Summary Stats (all roles) ── */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
        <StatCard label="Stock Items" value={rd.stockSummary?.total_items ?? d.totalItems} icon={<Box className="h-4 w-4 text-muted-foreground" />} />
        <StatCard label="Stock Value" value={`Rs ${fmtCurrency(rd.stockSummary?.total_value ?? d.totalStockValue)}`} icon={<IndianRupee className="h-4 w-4 text-muted-foreground" />} />
        <StatCard label="Low Stock" value={rd.lowStockItems?.length ?? d.lowStockItems} icon={<TrendingDown className="h-4 w-4 text-amber-500" />} variant={(rd.lowStockItems?.length || d.lowStockItems) > 0 ? "warning" : undefined} />
        <StatCard label="Expiry Alerts" value={rd.expiryAlerts?.length ?? d.expiringItems} icon={<AlertTriangle className="h-4 w-4 text-red-500" />} variant={(rd.expiryAlerts?.length || d.expiringItems) > 0 ? "danger" : undefined} />
        {dashRole !== "auditor" ? (
          <StatCard label="Pending GRN" value={rd.pendingGRNs?.length ?? d.pendingGRN} icon={<ReceiptText className="h-4 w-4 text-purple-500" />} />
        ) : (
          <StatCard label="Active Vendors" value={d.totalVendors} icon={<Truck className="h-4 w-4 text-muted-foreground" />} />
        )}
      </div>

      {/* ── Org Admin / Branch Admin: Cross-branch summary, slow-moving, vendor perf ── */}
      {(dashRole === "org_admin" || dashRole === "branch_admin") && (
        <>
          {(rd.branchStock || []).length > 0 && (
            <div>
              <SectionHeader title="Cross-Branch Stock Summary" />
              <MiniTable
                columns={[
                  { key: "branch_name", label: "Branch", render: (v) => <span className="font-medium">{v}</span> },
                  { key: "item_count", label: "Items", align: "right" },
                  { key: "total_qty", label: "Total Qty", align: "right" },
                  { key: "total_value", label: "Value", align: "right", render: (v) => `Rs ${fmtCurrency(v)}` },
                ]}
                rows={rd.branchStock}
              />
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="border rounded-lg p-4">
              <h3 className="text-sm font-semibold mb-4">Stock Value by Type</h3>
              {typeData.length > 0 ? (
                <>
                  <ResponsiveContainer width="100%" height={190}>
                    <BarChart data={typeData}>
                      <XAxis dataKey="name" tick={{ fontSize: 10 }} />
                      <YAxis tick={{ fontSize: 10 }} tickFormatter={(v) => fmtCurrency(v)} />
                      <Tooltip formatter={(v: number) => `Rs ${fmtCurrency(v)}`} />
                      <Bar dataKey="value" radius={[4, 4, 0, 0]}>
                        {typeData.map((_: any, i: number) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                  <div className="flex flex-wrap gap-3 mt-2 justify-center">
                    {typeData.map((d: any, i: number) => (
                      <div key={i} className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                        <span className="inline-block w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: COLORS[i % COLORS.length] }} />
                        {d.name}
                      </div>
                    ))}
                  </div>
                </>
              ) : <p className="text-sm text-muted-foreground text-center py-8">No data</p>}
            </div>
            <div className="border rounded-lg p-4">
              <h3 className="text-sm font-semibold mb-4">Items by Category</h3>
              {catData.length > 0 ? (
                <>
                  <ResponsiveContainer width="100%" height={190}>
                    <PieChart>
                      <Pie data={catData} dataKey="value" nameKey="name" cx="50%" cy="50%" outerRadius={80} label={({ name, value }: any) => `${name}: ${value}`}>
                        {catData.map((_: any, i: number) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
                      </Pie>
                      <Tooltip />
                    </PieChart>
                  </ResponsiveContainer>
                  <div className="flex flex-wrap gap-3 mt-2 justify-center">
                    {catData.map((d: any, i: number) => (
                      <div key={i} className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                        <span className="inline-block w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: COLORS[i % COLORS.length] }} />
                        {d.name}
                      </div>
                    ))}
                  </div>
                </>
              ) : <p className="text-sm text-muted-foreground text-center py-8">No data</p>}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <StatCard label="Pending Indents" value={rd.pendingIndents?.length ?? 0} icon={<FileText className="h-4 w-4 text-blue-500" />} />
            <StatCard label="Pending POs" value={rd.pendingPOs?.length ?? 0} icon={<ClipboardList className="h-4 w-4 text-orange-500" />} />
            {rd.disposalSummary && (
              <StatCard label="Write-off Total" value={`Rs ${fmtCurrency(rd.disposalSummary.total_writeoff || 0)}`} icon={<Trash2 className="h-4 w-4 text-red-500" />} variant={parseFloat(rd.disposalSummary.total_writeoff || "0") > 0 ? "danger" : undefined} />
            )}
          </div>

          {(rd.vendorPerformance || []).length > 0 && (
            <div>
              <SectionHeader title="Vendor Performance" subtitle="Active vendors with purchase history" />
              <MiniTable
                columns={[
                  { key: "company_name", label: "Vendor", render: (v) => <span className="font-medium">{v}</span> },
                  { key: "total_pos", label: "POs", align: "right" },
                  { key: "total_grns", label: "GRNs", align: "right" },
                  { key: "total_po_value", label: "PO Value", align: "right", render: (v) => `Rs ${fmtCurrency(v)}` },
                  { key: "avg_delivery_days", label: "Avg Delivery (days)", align: "right", render: (v) => <span className={parseInt(v) > 14 ? "text-red-600 font-medium" : "text-green-700 font-medium"}>{v}d</span> },
                ]}
                rows={rd.vendorPerformance}
              />
            </div>
          )}

          {(rd.slowMoving || []).length > 0 && (
            <div>
              <SectionHeader title="Slow-Moving Items" subtitle="No movement in 60+ days" />
              <MiniTable
                columns={[
                  { key: "item_name", label: "Item", render: (v, r) => <span className="font-medium">{v} <span className="text-muted-foreground font-mono">({r.item_code})</span></span> },
                  { key: "current_qty", label: "Qty", align: "right" },
                  { key: "value", label: "Value", align: "right", render: (v) => `Rs ${fmtCurrency(v)}` },
                  { key: "branch_name", label: "Branch" },
                  { key: "last_movement", label: "Last Movement", render: (v) => v || "Never" },
                ]}
                rows={rd.slowMoving}
              />
            </div>
          )}
        </>
      )}

      {/* ── Branch Manager: Today's activity, pending approvals ── */}
      {dashRole === "branch_manager" && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <StatCard label="GRNs Today" value={rd.todayGRNs?.count ?? 0} icon={<ReceiptText className="h-4 w-4 text-green-500" />} />
            <StatCard label="GRN Value Today" value={`Rs ${fmtCurrency(rd.todayGRNs?.value ?? 0)}`} icon={<IndianRupee className="h-4 w-4 text-green-500" />} />
            <StatCard label="Pending Indents" value={rd.pendingIndents?.length ?? 0} icon={<FileText className="h-4 w-4 text-blue-500" />} />
            <StatCard label="Pending POs" value={rd.pendingPOs?.length ?? 0} icon={<ClipboardList className="h-4 w-4 text-orange-500" />} />
          </div>

          {(rd.pendingApprovals || []).length > 0 && (
            <div className="border border-blue-200 rounded-lg p-4 bg-blue-50/20">
              <SectionHeader title="Awaiting Your Approval" />
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {(rd.pendingApprovals || []).map((pa: any) => (
                  <div key={pa.type} className="rounded-md border bg-white p-3 text-center">
                    <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-medium">{pa.type}s</p>
                    <p className={`text-xl font-bold mt-1 ${pa.count > 0 ? "text-blue-700" : "text-muted-foreground"}`}>{pa.count}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {(rd.pendingIndents || []).length > 0 && (
            <div>
              <SectionHeader title="Pending Indents" />
              <MiniTable
                columns={[
                  { key: "indent_number", label: "Indent #", render: (v) => <span className="font-mono font-medium">{v}</span> },
                  { key: "request_date", label: "Date" },
                  { key: "department_name", label: "Department" },
                  { key: "priority", label: "Priority", render: (v) => <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${v === "urgent" ? "bg-red-100 text-red-700" : v === "high" ? "bg-orange-100 text-orange-700" : "bg-gray-100 text-gray-700"}`}>{v || "normal"}</span> },
                  { key: "status", label: "Status", render: (v) => <StatusBadge status={v} /> },
                ]}
                rows={rd.pendingIndents}
              />
            </div>
          )}
        </>
      )}

      {/* ── Store Keeper: Today's ops ── */}
      {dashRole === "store_keeper" && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <StatCard label="Receipts Today" value={rd.todayReceipts?.count ?? 0} icon={<Download className="h-4 w-4 text-green-500" />} />
            <StatCard label="Receipt Value" value={`Rs ${fmtCurrency(rd.todayReceipts?.value ?? 0)}`} icon={<IndianRupee className="h-4 w-4 text-green-500" />} />
            <StatCard label="Issues Today" value={rd.todayIssues?.count ?? 0} icon={<Upload className="h-4 w-4 text-blue-500" />} />
            <StatCard label="Transfers" value={`${rd.todayTransfers?.outgoing ?? 0} out / ${rd.todayTransfers?.incoming ?? 0} in`} icon={<ArrowLeftRight className="h-4 w-4 text-indigo-500" />} />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <StatCard label="Pending GRN to Process" value={rd.pendingGRNs?.length ?? 0} icon={<ReceiptText className="h-4 w-4 text-purple-500" />} variant={(rd.pendingGRNs?.length || 0) > 0 ? "warning" : undefined} />
            <StatCard label="Pending Indents" value={rd.pendingIndents?.length ?? 0} icon={<FileText className="h-4 w-4 text-blue-500" />} />
          </div>

          {(rd.pendingGRNs || []).length > 0 && (
            <div>
              <SectionHeader title="GRNs Awaiting Processing" />
              <MiniTable
                columns={[
                  { key: "grn_number", label: "GRN #", render: (v) => <span className="font-mono font-medium">{v}</span> },
                  { key: "receive_date", label: "Date" },
                  { key: "vendor_name", label: "Vendor" },
                  { key: "invoice_amount", label: "Amount", align: "right", render: (v) => v ? `Rs ${fmtCurrency(v)}` : "-" },
                  { key: "status", label: "Status", render: (v) => <StatusBadge status={v} /> },
                ]}
                rows={rd.pendingGRNs}
              />
            </div>
          )}
        </>
      )}

      {/* ── Auditor: Transaction summary, logs ── */}
      {dashRole === "auditor" && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <StatCard label="Total Items" value={d.totalItems} icon={<Box className="h-4 w-4 text-muted-foreground" />} />
            <StatCard label="Total Vendors" value={d.totalVendors} icon={<Truck className="h-4 w-4 text-muted-foreground" />} />
            <StatCard label="Categories" value={d.totalCategories} icon={<Package className="h-4 w-4 text-muted-foreground" />} />
            <StatCard label="Pending POs" value={rd.pendingPOs?.length ?? 0} icon={<ClipboardList className="h-4 w-4 text-orange-500" />} />
          </div>

          {(rd.transactionSummary || []).length > 0 && (
            <div>
              <SectionHeader title="Transaction Summary by Type" subtitle="All-time aggregates" />
              <MiniTable
                columns={[
                  { key: "transaction_type", label: "Type", render: (v) => <StatusBadge status={v} /> },
                  { key: "count", label: "Count", align: "right" },
                  { key: "total_value", label: "Total Value", align: "right", render: (v) => `Rs ${fmtCurrency(v)}` },
                ]}
                rows={rd.transactionSummary}
              />
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {(rd.adjustmentLog || []).length > 0 && (
              <div>
                <SectionHeader title="Stock Adjustment Log" subtitle="Most recent" />
                <MiniTable
                  columns={[
                    { key: "adjustment_number", label: "Adj #", render: (v) => <span className="font-mono text-xs">{v}</span> },
                    { key: "adjustment_date", label: "Date" },
                    { key: "adjustment_type", label: "Type" },
                    { key: "status", label: "Status", render: (v) => <StatusBadge status={v} /> },
                    { key: "approved_by", label: "Approved By" },
                  ]}
                  rows={rd.adjustmentLog}
                />
              </div>
            )}

            {(rd.disposalLog || []).length > 0 && (
              <div>
                <SectionHeader title="Disposal Log" subtitle="Most recent" />
                <MiniTable
                  columns={[
                    { key: "disposal_number", label: "Disp #", render: (v) => <span className="font-mono text-xs">{v}</span> },
                    { key: "disposal_date", label: "Date" },
                    { key: "disposal_type", label: "Type" },
                    { key: "status", label: "Status", render: (v) => <StatusBadge status={v} /> },
                    { key: "write_off_value", label: "Write-off", align: "right", render: (v) => v ? `Rs ${fmtCurrency(v)}` : "-" },
                    { key: "certificate_number", label: "Cert #" },
                  ]}
                  rows={rd.disposalLog}
                />
              </div>
            )}
          </div>

          {(rd.recentActivity || []).length > 0 && (
            <div>
              <SectionHeader title="Recent Ledger Activity" subtitle="Last 30 transactions" />
              <MiniTable
                columns={[
                  { key: "transaction_date", label: "Date" },
                  { key: "transaction_type", label: "Type", render: (v) => <StatusBadge status={v} /> },
                  { key: "item_name", label: "Item", render: (v, r) => <span>{v} <span className="text-muted-foreground font-mono text-[10px]">({r.item_code})</span></span> },
                  { key: "quantity_in", label: "In", align: "right", render: (v) => v > 0 ? <span className="text-green-600 font-medium">+{v}</span> : <span className="text-muted-foreground">-</span> },
                  { key: "quantity_out", label: "Out", align: "right", render: (v) => v > 0 ? <span className="text-red-600 font-medium">-{v}</span> : <span className="text-muted-foreground">-</span> },
                  { key: "balance_qty", label: "Balance", align: "right" },
                  { key: "total_value", label: "Value", align: "right", render: (v) => v ? `Rs ${parseFloat(v).toFixed(2)}` : "-" },
                  { key: "remarks", label: "Remarks", render: (v) => <span className="text-muted-foreground truncate max-w-[150px] inline-block">{v || "-"}</span> },
                ]}
                rows={rd.recentActivity}
              />
            </div>
          )}
        </>
      )}

      {/* ── Expiry & Low Stock panels (all roles) ── */}
      <ExpiryAlertsPanel alerts={rd.expiryAlerts} />
      <LowStockPanel items={rd.lowStockItems} />
    </div>
  );
}

// ────────── Items Tab ──────────
function ItemsTab() {
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [catFilter, setCatFilter] = useState("all");
  const [subCatFilter, setSubCatFilter] = useState("all");
  const [expiryFilter, setExpiryFilter] = useState("all");
  const [batchFilter, setBatchFilter] = useState("all");
  const [showFilters, setShowFilters] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [showHsn, setShowHsn] = useState(false);
  const [hsnSearch, setHsnSearch] = useState("");
  const [importResult, setImportResult] = useState<any>(null);
  const qc = useQueryClient();
  const params = new URLSearchParams();
  if (search) params.set("search", search);
  if (typeFilter !== "all") params.set("itemType", typeFilter);
  if (catFilter !== "all") params.set("categoryId", catFilter);
  if (subCatFilter !== "all") params.set("subCategoryId", subCatFilter);
  if (expiryFilter !== "all") params.set("expiryTracked", expiryFilter);
  if (batchFilter !== "all") params.set("batchTracked", batchFilter);

  const { data: items = [] } = useFetch<any[]>(["inv-items", search, typeFilter, catFilter, subCatFilter, expiryFilter, batchFilter], `/inventory/items?${params}`);
  const { data: categories = [] } = useFetch<any[]>(["inv-categories"], "/inventory/categories");
  const hsnParams = new URLSearchParams();
  if (hsnSearch) hsnParams.set("search", hsnSearch);
  const { data: hsnCodes = [] } = useFetch<any[]>(["inv-hsn", hsnSearch], `/inventory/hsn-codes?${hsnParams}`);

  const parentCategories = categories.filter((c: any) => !c.parentId);
  const subCategories = categories.filter((c: any) => c.parentId && (catFilter === "all" || c.parentId === parseInt(catFilter)));

  const addMutation = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/inventory/items`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["inv-items"] }); setShowAdd(false); },
  });

  const importMutation = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/inventory/items/bulk-import`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }),
    onSuccess: (data) => { setImportResult(data); qc.invalidateQueries({ queryKey: ["inv-items"] }); },
  });

  const [form, setForm] = useState<any>({ itemCode: "", name: "", genericName: "", categoryId: "", subCategoryId: "", unitOfMeasure: "Nos", itemType: "general", reorderLevel: 10, maxLevel: 500, minLevel: 5, unitCost: "", mrp: "", manufacturer: "", hsnCode: "", storageCondition: "", isExpiryTracked: false, isBatchTracked: false });

  const formSubCategories = categories.filter((c: any) => c.parentId && form.categoryId && c.parentId === parseInt(form.categoryId));

  const handleCsvUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const text = ev.target?.result as string;
      const lines = text.split("\n").filter(l => l.trim());
      if (lines.length < 2) return;
      const headers = lines[0].split(",").map(h => h.trim().toLowerCase());
      const items = lines.slice(1).map(line => {
        const vals = line.split(",").map(v => v.trim().replace(/^"|"$/g, ""));
        const row: any = {};
        headers.forEach((h, i) => {
          const v = vals[i] || "";
          if (h === "itemcode" || h === "item_code") row.itemCode = v;
          else if (h === "name") row.name = v;
          else if (h === "genericname" || h === "generic_name") row.genericName = v;
          else if (h === "unitofmeasure" || h === "unit_of_measure" || h === "uom") row.unitOfMeasure = v || "Nos";
          else if (h === "hsncode" || h === "hsn_code" || h === "hsn") row.hsnCode = v;
          else if (h === "gstrate" || h === "gst_rate" || h === "gst") row.gstRate = v;
          else if (h === "itemtype" || h === "item_type" || h === "type") row.itemType = v || "general";
          else if (h === "manufacturer") row.manufacturer = v;
          else if (h === "unitcost" || h === "unit_cost") row.unitCost = v;
          else if (h === "mrp") row.mrp = v;
          else if (h === "reorderlevel" || h === "reorder_level") row.reorderLevel = parseInt(v) || 10;
          else if (h === "maxlevel" || h === "max_level") row.maxLevel = parseInt(v) || 500;
          else if (h === "minlevel" || h === "min_level") row.minLevel = parseInt(v) || 5;
          else if (h === "storagecondition" || h === "storage_condition") row.storageCondition = v;
          else if (h === "expirytracked" || h === "is_expiry_tracked") row.isExpiryTracked = v === "true" || v === "1" || v === "yes";
          else if (h === "batchtracked" || h === "is_batch_tracked") row.isBatchTracked = v === "true" || v === "1" || v === "yes";
        });
        return row;
      }).filter(r => r.itemCode && r.name);
      if (items.length > 0) importMutation.mutate({ items });
    };
    reader.readAsText(file);
    e.target.value = "";
  };

  const downloadTemplate = () => {
    const header = "itemCode,name,genericName,unitOfMeasure,hsnCode,gstRate,itemType,manufacturer,unitCost,mrp,reorderLevel,maxLevel,minLevel,storageCondition,expiryTracked,batchTracked";
    const sample = "ITEM-001,Sample Item,Generic Name,Nos,30049099,12,medicine,Manufacturer,100.00,150.00,10,500,5,Room Temperature,true,true";
    const blob = new Blob([header + "\n" + sample + "\n"], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = "item_import_template.csv"; a.click();
    URL.revokeObjectURL(url);
  };

  const activeFilterCount = [typeFilter, catFilter, subCatFilter, expiryFilter, batchFilter].filter(f => f !== "all").length;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 flex-1">
          <div className="relative flex-1 max-w-sm">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input placeholder="Search by name, code, or generic name..." value={search} onChange={e => setSearch(e.target.value)} className="pl-9" />
          </div>
          <BarcodeScanner onScan={(code) => setSearch(code)} buttonSize="sm" buttonVariant="outline" label="Scan" />
          <Button variant="outline" size="sm" onClick={() => setShowFilters(!showFilters)} className={activeFilterCount > 0 ? "border-blue-400 text-blue-700" : ""}>
            <Filter className="h-3.5 w-3.5 mr-1" />Filters{activeFilterCount > 0 && ` (${activeFilterCount})`}
          </Button>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => setShowHsn(true)}>HSN Lookup</Button>
          <Button variant="outline" size="sm" onClick={() => setShowImport(true)}><Upload className="h-3.5 w-3.5 mr-1" />Import CSV</Button>
          <Dialog open={showAdd} onOpenChange={setShowAdd}>
            <DialogTrigger asChild><Button size="sm"><Plus className="h-4 w-4 mr-1" />Add Item</Button></DialogTrigger>
            <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
              <DialogHeader><DialogTitle>Add New Item</DialogTitle></DialogHeader>
              <div className="grid grid-cols-2 gap-4">
                <div><Label>Item Code *</Label><Input value={form.itemCode} onChange={e => setForm({ ...form, itemCode: e.target.value })} /></div>
                <div><Label>Name *</Label><Input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></div>
                <div><Label>Generic Name</Label><Input value={form.genericName} onChange={e => setForm({ ...form, genericName: e.target.value })} /></div>
                <div><Label>Category</Label>
                  <Select value={form.categoryId?.toString() || ""} onValueChange={v => setForm({ ...form, categoryId: parseInt(v), subCategoryId: "" })}>
                    <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                    <SelectContent>{parentCategories.map((c: any) => <SelectItem key={c.id} value={c.id.toString()}>{c.name}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div><Label>Sub-Category</Label>
                  <Select value={form.subCategoryId?.toString() || ""} onValueChange={v => setForm({ ...form, subCategoryId: parseInt(v) })} disabled={!form.categoryId || formSubCategories.length === 0}>
                    <SelectTrigger><SelectValue placeholder={formSubCategories.length === 0 ? "No sub-categories" : "Select"} /></SelectTrigger>
                    <SelectContent>{formSubCategories.map((c: any) => <SelectItem key={c.id} value={c.id.toString()}>{c.name}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div><Label>Unit of Measure</Label><Input value={form.unitOfMeasure} onChange={e => setForm({ ...form, unitOfMeasure: e.target.value })} /></div>
                <div><Label>Item Type</Label>
                  <Select value={form.itemType} onValueChange={v => setForm({ ...form, itemType: v })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="medicine">Medicine</SelectItem>
                      <SelectItem value="surgical">Surgical</SelectItem>
                      <SelectItem value="equipment">Equipment</SelectItem>
                      <SelectItem value="reagent">Reagent</SelectItem>
                      <SelectItem value="general">General</SelectItem>
                      <SelectItem value="perishable">Perishable</SelectItem>
                      <SelectItem value="fmcg">FMCG</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div><Label>HSN/SAC Code</Label><Input value={form.hsnCode} onChange={e => setForm({ ...form, hsnCode: e.target.value })} placeholder="e.g. 30049099" /></div>
                <div><Label>Manufacturer</Label><Input value={form.manufacturer} onChange={e => setForm({ ...form, manufacturer: e.target.value })} /></div>
                <div><Label>Unit Cost</Label><Input value={form.unitCost} onChange={e => setForm({ ...form, unitCost: e.target.value })} /></div>
                <div><Label>MRP</Label><Input value={form.mrp} onChange={e => setForm({ ...form, mrp: e.target.value })} /></div>
                <div><Label>Storage Condition</Label><Input value={form.storageCondition} onChange={e => setForm({ ...form, storageCondition: e.target.value })} placeholder="e.g. 2-8C Refrigerated" /></div>
                <div><Label>Reorder Level</Label><Input type="number" value={form.reorderLevel} onChange={e => setForm({ ...form, reorderLevel: parseInt(e.target.value) || 0 })} /></div>
                <div><Label>Min Level</Label><Input type="number" value={form.minLevel} onChange={e => setForm({ ...form, minLevel: parseInt(e.target.value) || 0 })} /></div>
                <div><Label>Max Level</Label><Input type="number" value={form.maxLevel} onChange={e => setForm({ ...form, maxLevel: parseInt(e.target.value) || 0 })} /></div>
                <div className="flex items-center gap-4 col-span-2">
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.isExpiryTracked} onChange={e => setForm({ ...form, isExpiryTracked: e.target.checked })} />Track Expiry</label>
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.isBatchTracked} onChange={e => setForm({ ...form, isBatchTracked: e.target.checked })} />Track Batch</label>
                </div>
              </div>
              <div className="flex justify-end gap-2 mt-4">
                <Button variant="outline" onClick={() => setShowAdd(false)}>Cancel</Button>
                <Button onClick={() => { const d = { ...form }; if (d.categoryId === "") delete d.categoryId; if (d.subCategoryId === "") delete d.subCategoryId; addMutation.mutate(d); }} disabled={!form.itemCode || !form.name || addMutation.isPending}>{addMutation.isPending ? "Saving..." : "Save Item"}</Button>
              </div>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      {showFilters && (
        <div className="flex items-center gap-3 p-3 border rounded-lg bg-muted/30 flex-wrap">
          <Select value={typeFilter} onValueChange={setTypeFilter}>
            <SelectTrigger className="w-[140px] h-8 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Types</SelectItem>
              <SelectItem value="medicine">Medicine</SelectItem>
              <SelectItem value="surgical">Surgical</SelectItem>
              <SelectItem value="equipment">Equipment</SelectItem>
              <SelectItem value="reagent">Reagent</SelectItem>
              <SelectItem value="general">General</SelectItem>
              <SelectItem value="perishable">Perishable</SelectItem>
              <SelectItem value="fmcg">FMCG</SelectItem>
            </SelectContent>
          </Select>
          <Select value={catFilter} onValueChange={v => { setCatFilter(v); setSubCatFilter("all"); }}>
            <SelectTrigger className="w-[170px] h-8 text-xs"><SelectValue placeholder="All Categories" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Categories</SelectItem>
              {parentCategories.map((c: any) => <SelectItem key={c.id} value={c.id.toString()}>{c.name}</SelectItem>)}
            </SelectContent>
          </Select>
          {subCategories.length > 0 && (
            <Select value={subCatFilter} onValueChange={setSubCatFilter}>
              <SelectTrigger className="w-[180px] h-8 text-xs"><SelectValue placeholder="All Sub-Categories" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Sub-Categories</SelectItem>
                {subCategories.map((c: any) => <SelectItem key={c.id} value={c.id.toString()}>{c.name}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
          <Select value={expiryFilter} onValueChange={setExpiryFilter}>
            <SelectTrigger className="w-[150px] h-8 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Expiry: All</SelectItem>
              <SelectItem value="true">Expiry Tracked</SelectItem>
              <SelectItem value="false">Not Tracked</SelectItem>
            </SelectContent>
          </Select>
          <Select value={batchFilter} onValueChange={setBatchFilter}>
            <SelectTrigger className="w-[150px] h-8 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Batch: All</SelectItem>
              <SelectItem value="true">Batch Tracked</SelectItem>
              <SelectItem value="false">Not Tracked</SelectItem>
            </SelectContent>
          </Select>
          {activeFilterCount > 0 && (
            <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={() => { setTypeFilter("all"); setCatFilter("all"); setSubCatFilter("all"); setExpiryFilter("all"); setBatchFilter("all"); }}>Clear All</Button>
          )}
        </div>
      )}

      <Dialog open={showImport} onOpenChange={(o) => { setShowImport(o); if (!o) setImportResult(null); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>Bulk Import Items (CSV)</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">Upload a CSV file with item data. Required columns: <code className="text-xs bg-muted px-1 rounded">itemCode</code>, <code className="text-xs bg-muted px-1 rounded">name</code>. Optional: genericName, unitOfMeasure, hsnCode, gstRate, itemType, manufacturer, unitCost, mrp, reorderLevel, maxLevel, minLevel, storageCondition, expiryTracked, batchTracked.</p>
            <div className="flex gap-3">
              <Button variant="outline" size="sm" onClick={downloadTemplate}><Download className="h-3.5 w-3.5 mr-1" />Download Template</Button>
              <label className="cursor-pointer">
                <Button variant="default" size="sm" asChild><span><Upload className="h-3.5 w-3.5 mr-1" />Upload CSV</span></Button>
                <input type="file" accept=".csv,.txt" className="hidden" onChange={handleCsvUpload} />
              </label>
            </div>
            {importMutation.isPending && <p className="text-sm text-blue-600">Importing items...</p>}
            {importResult && (
              <div className="p-3 border rounded-lg bg-muted/30 text-sm space-y-1">
                <p className="font-medium">Import Complete</p>
                <p className="text-green-700">Imported: {importResult.imported}</p>
                {importResult.skipped > 0 && <p className="text-amber-700">Skipped (duplicates): {importResult.skipped}</p>}
                {importResult.errors?.length > 0 && (
                  <div className="text-xs text-red-600 max-h-32 overflow-y-auto mt-1">
                    {importResult.errors.map((e: string, i: number) => <p key={i}>{e}</p>)}
                  </div>
                )}
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={showHsn} onOpenChange={setShowHsn}>
        <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
          <DialogHeader><DialogTitle>HSN / SAC Code Lookup</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input placeholder="Search by code or description..." value={hsnSearch} onChange={e => setHsnSearch(e.target.value)} className="pl-9" />
            </div>
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-sm">
                <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                  <th className="p-2">Code</th><th className="p-2">Type</th><th className="p-2">Description</th><th className="p-2 text-right">GST %</th>
                </tr></thead>
                <tbody>
                  {hsnCodes.map((h: any) => (
                    <tr key={h.id} className="border-b last:border-0 hover:bg-muted/30">
                      <td className="p-2 font-mono text-xs font-medium">{h.code}</td>
                      <td className="p-2"><span className={`text-xs px-1.5 py-0.5 rounded ${h.codeType === "sac" ? "bg-blue-100 text-blue-700" : "bg-gray-100"}`}>{h.codeType.toUpperCase()}</span></td>
                      <td className="p-2 text-muted-foreground">{h.description}</td>
                      <td className="p-2 text-right">{parseFloat(h.gstRate)}%</td>
                    </tr>
                  ))}
                  {hsnCodes.length === 0 && <tr><td colSpan={4} className="p-4 text-center text-muted-foreground">No codes found</td></tr>}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-muted-foreground">{hsnCodes.length} codes</p>
          </div>
        </DialogContent>
      </Dialog>

      <div className="border rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
              <th className="p-3">Code</th><th className="p-3">Name</th><th className="p-3">Category</th><th className="p-3">Sub-Category</th>
              <th className="p-3">Type</th><th className="p-3">UoM</th><th className="p-3 text-right">Unit Cost</th>
              <th className="p-3 text-right">MRP</th><th className="p-3 text-right">Stock</th><th className="p-3 text-right">Reorder</th>
            </tr></thead>
            <tbody>
              {items.map((it: any) => {
                const isLow = it.stockQty <= it.reorderLevel;
                return (
                  <tr key={it.id} className={`border-b last:border-0 hover:bg-muted/30 ${isLow ? "bg-amber-50" : ""}`}>
                    <td className="p-3 font-mono text-xs">{it.itemCode}</td>
                    <td className="p-3 font-medium">
                      <div>{it.name}</div>
                      {it.genericName && <div className="text-xs text-muted-foreground">{it.genericName}</div>}
                    </td>
                    <td className="p-3 text-muted-foreground">{it.categoryName || "-"}</td>
                    <td className="p-3 text-muted-foreground text-xs">{it.subCategoryName || "-"}</td>
                    <td className="p-3"><span className="px-1.5 py-0.5 rounded text-xs bg-gray-100">{it.itemType}</span></td>
                    <td className="p-3">{it.unitOfMeasure}</td>
                    <td className="p-3 text-right">{it.unitCost ? `Rs ${parseFloat(it.unitCost).toFixed(2)}` : "-"}</td>
                    <td className="p-3 text-right">{it.mrp ? `Rs ${parseFloat(it.mrp).toFixed(2)}` : "-"}</td>
                    <td className={`p-3 text-right font-medium ${isLow ? "text-amber-600" : ""}`}>{it.stockQty}{isLow && <AlertTriangle className="inline h-3 w-3 ml-1" />}</td>
                    <td className="p-3 text-right text-muted-foreground">{it.reorderLevel}</td>
                  </tr>
                );
              })}
              {items.length === 0 && <tr><td colSpan={10} className="p-6 text-center text-muted-foreground">No items found</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      <p className="text-xs text-muted-foreground">{items.length} items</p>
    </div>
  );
}

// ────────── Vendors Tab ──────────
function VendorsTab() {
  const [showAdd, setShowAdd] = useState(false);
  const [selectedVendor, setSelectedVendor] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const qc = useQueryClient();
  const { data: vendors = [] } = useFetch<any[]>(["inv-vendors"], "/inventory/vendors");

  const addMutation = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/inventory/vendors`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["inv-vendors"] }); setShowAdd(false); },
  });

  const [form, setForm] = useState<any>({ name: "", contactPerson: "", phone: "", email: "", gstin: "", pan: "", address: "", city: "", state: "", paymentTerms: "Net 30", leadTimeDays: 7, vendorType: "supplier" });

  const filtered = vendors.filter((v: any) => {
    if (search && !v.name.toLowerCase().includes(search.toLowerCase()) && !(v.contactPerson || "").toLowerCase().includes(search.toLowerCase())) return false;
    if (typeFilter !== "all" && v.vendorType !== typeFilter) return false;
    return true;
  });

  if (selectedVendor) return <VendorDetail vendorId={selectedVendor} onBack={() => setSelectedVendor(null)} />;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 flex-1">
          <div className="relative flex-1 max-w-sm">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input placeholder="Search vendors..." value={search} onChange={e => setSearch(e.target.value)} className="pl-9" />
          </div>
          <Select value={typeFilter} onValueChange={setTypeFilter}>
            <SelectTrigger className="w-[150px]"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Types</SelectItem>
              <SelectItem value="supplier">Supplier</SelectItem>
              <SelectItem value="distributor">Distributor</SelectItem>
              <SelectItem value="manufacturer">Manufacturer</SelectItem>
              <SelectItem value="importer">Importer</SelectItem>
            </SelectContent>
          </Select>
          <p className="text-sm text-muted-foreground">{filtered.length} vendors</p>
        </div>
        <Dialog open={showAdd} onOpenChange={setShowAdd}>
          <DialogTrigger asChild><Button size="sm"><Plus className="h-4 w-4 mr-1" />Add Vendor</Button></DialogTrigger>
          <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
            <DialogHeader><DialogTitle>Add New Vendor</DialogTitle></DialogHeader>
            <div className="grid grid-cols-2 gap-4">
              <div><Label>Company Name *</Label><Input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></div>
              <div><Label>Contact Person</Label><Input value={form.contactPerson} onChange={e => setForm({ ...form, contactPerson: e.target.value })} /></div>
              <div><Label>Phone</Label><Input value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} /></div>
              <div><Label>Email</Label><Input value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} /></div>
              <div><Label>GSTIN</Label><Input value={form.gstin} onChange={e => setForm({ ...form, gstin: e.target.value })} placeholder="e.g. 07AABCT1332L1ZS" /></div>
              <div><Label>PAN</Label><Input value={form.pan} onChange={e => setForm({ ...form, pan: e.target.value })} placeholder="e.g. AABCT1332L" /></div>
              <div><Label>Payment Terms</Label>
                <Select value={form.paymentTerms} onValueChange={v => setForm({ ...form, paymentTerms: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="Net 15">Net 15</SelectItem>
                    <SelectItem value="Net 30">Net 30</SelectItem>
                    <SelectItem value="Net 45">Net 45</SelectItem>
                    <SelectItem value="Net 60">Net 60</SelectItem>
                    <SelectItem value="Advance">Advance</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div><Label>Lead Time (days)</Label><Input type="number" value={form.leadTimeDays} onChange={e => setForm({ ...form, leadTimeDays: parseInt(e.target.value) || 7 })} /></div>
              <div><Label>Vendor Type</Label>
                <Select value={form.vendorType} onValueChange={v => setForm({ ...form, vendorType: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="supplier">Supplier</SelectItem>
                    <SelectItem value="distributor">Distributor</SelectItem>
                    <SelectItem value="manufacturer">Manufacturer</SelectItem>
                    <SelectItem value="importer">Importer</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="col-span-2"><Label>Address</Label><Textarea rows={2} value={form.address} onChange={e => setForm({ ...form, address: e.target.value })} /></div>
              <div><Label>City</Label><Input value={form.city} onChange={e => setForm({ ...form, city: e.target.value })} /></div>
              <div><Label>State</Label><Input value={form.state} onChange={e => setForm({ ...form, state: e.target.value })} /></div>
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <Button variant="outline" onClick={() => setShowAdd(false)}>Cancel</Button>
              <Button onClick={() => addMutation.mutate(form)} disabled={!form.name || addMutation.isPending}>{addMutation.isPending ? "Saving..." : "Save Vendor"}</Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
            <th className="p-3">Vendor</th><th className="p-3">Contact</th><th className="p-3">GSTIN</th>
            <th className="p-3">Type</th><th className="p-3">Payment</th><th className="p-3">Lead Time</th>
            <th className="p-3 text-center">Rating</th><th className="p-3">Actions</th>
          </tr></thead>
          <tbody>
            {filtered.map((v: any) => (
              <tr key={v.id} className="border-b last:border-0 hover:bg-muted/30">
                <td className="p-3">
                  <div className="font-medium">{v.name}</div>
                  {v.city && <div className="text-xs text-muted-foreground">{v.city}{v.state ? `, ${v.state}` : ""}</div>}
                </td>
                <td className="p-3 text-xs">
                  {v.contactPerson && <div>{v.contactPerson}</div>}
                  {v.phone && <div className="text-muted-foreground">{v.phone}</div>}
                  {v.email && <div className="text-muted-foreground">{v.email}</div>}
                </td>
                <td className="p-3 font-mono text-xs">{v.gstin || "-"}</td>
                <td className="p-3"><span className="px-1.5 py-0.5 rounded text-xs bg-gray-100 capitalize">{v.vendorType}</span></td>
                <td className="p-3 text-xs">{v.paymentTerms}</td>
                <td className="p-3 text-xs">{v.leadTimeDays}d</td>
                <td className="p-3 text-center">{renderRating(parseFloat(v.rating || "0"))}</td>
                <td className="p-3"><Button variant="ghost" size="sm" onClick={() => setSelectedVendor(v.id)}><Eye className="h-3.5 w-3.5 mr-1" />View</Button></td>
              </tr>
            ))}
            {filtered.length === 0 && <tr><td colSpan={8} className="p-6 text-center text-muted-foreground">No vendors found</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function renderRating(r: number) {
  if (r <= 0) return <span className="text-xs text-muted-foreground">-</span>;
  const color = r >= 4.5 ? "text-green-700" : r >= 3.5 ? "text-blue-700" : r >= 2.5 ? "text-amber-600" : "text-red-600";
  return <span className={`text-xs font-medium ${color}`}>{r.toFixed(1)}/5</span>;
}

// ────────── Vendor Detail View ──────────
function VendorDetail({ vendorId, onBack }: { vendorId: number; onBack: () => void }) {
  const [detailTab, setDetailTab] = useState<"overview" | "items" | "contracts" | "performance" | "portal_users">("overview");
  const { data: vendor } = useFetch<any>(["inv-vendor", vendorId], `/inventory/vendors/${vendorId}`);
  const { data: vendorItems = [] } = useFetch<any[]>(["inv-vendor-items", vendorId], `/inventory/vendors/${vendorId}/items`);
  const { data: contracts = [] } = useFetch<any[]>(["inv-rate-contracts", vendorId], `/inventory/rate-contracts?vendorId=${vendorId}`);
  const { data: perfData } = useFetch<any>(["inv-vendor-perf", vendorId], `/inventory/vendors/${vendorId}/performance`);
  const { data: allItems = [] } = useFetch<any[]>(["inv-items-all"], `/inventory/items`);
  const qc = useQueryClient();
  const [showAddItem, setShowAddItem] = useState(false);
  const [showAddContract, setShowAddContract] = useState(false);
  const [addItemForm, setAddItemForm] = useState<any>({ itemId: "", vendorItemCode: "", isPreferred: false, remarks: "" });
  const [addContractForm, setAddContractForm] = useState<any>({ contractNumber: "", itemId: "", contractRate: "", gstRate: "18", minOrderQty: 1, maxOrderQty: "", validFrom: "", validTo: "", termsConditions: "" });

  const addItemMut = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/inventory/vendors/${vendorId}/items`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["inv-vendor-items", vendorId] }); qc.invalidateQueries({ queryKey: ["inv-vendor", vendorId] }); setShowAddItem(false); setAddItemForm({ itemId: "", vendorItemCode: "", isPreferred: false, remarks: "" }); },
  });

  const addContractMut = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/inventory/rate-contracts`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["inv-rate-contracts", vendorId] }); qc.invalidateQueries({ queryKey: ["inv-vendor", vendorId] }); setShowAddContract(false); },
  });

  const removeItemMut = useMutation({
    mutationFn: (id: number) => authFetch(`${API}/inventory/vendor-items/${id}`, { method: "DELETE" }).then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["inv-vendor-items", vendorId] }); qc.invalidateQueries({ queryKey: ["inv-vendor", vendorId] }); },
  });

  if (!vendor) return <div className="p-8 text-center text-muted-foreground">Loading...</div>;

  const perfRecords = perfData?.records || [];
  const perfSummary = perfData?.summary;
  const activeItems = vendorItems.filter((vi: any) => vi.isActive);
  const activeContracts = contracts.filter((c: any) => c.status === "active");
  const expiredContracts = contracts.filter((c: any) => c.status === "expired");

  const perfChartData = [...perfRecords].reverse().map((r: any) => ({
    month: `${["", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][r.periodMonth]} ${r.periodYear.toString().slice(-2)}`,
    delivery: parseFloat(r.deliveryScore || "0"),
    quality: parseFloat(r.qualityScore || "0"),
    overall: parseFloat(r.overallScore || "0"),
  }));

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
        <div className="flex-1">
          <h3 className="text-lg font-semibold">{vendor.name}</h3>
          <p className="text-xs text-muted-foreground">{vendor.city}{vendor.state ? `, ${vendor.state}` : ""} -- {vendor.vendorType} -- {vendor.paymentTerms}</p>
        </div>
        {renderRating(parseFloat(vendor.rating || "0"))}
      </div>

      <div className="grid grid-cols-4 gap-4">
        <div className="border rounded-lg p-3 text-center"><div className="text-2xl font-semibold">{vendor.itemCount}</div><div className="text-xs text-muted-foreground">Items Supplied</div></div>
        <div className="border rounded-lg p-3 text-center"><div className="text-2xl font-semibold">{vendor.activeContracts}</div><div className="text-xs text-muted-foreground">Active Contracts</div></div>
        <div className="border rounded-lg p-3 text-center"><div className="text-2xl font-semibold">{vendor.totalPOs}</div><div className="text-xs text-muted-foreground">Purchase Orders</div></div>
        <div className="border rounded-lg p-3 text-center"><div className="text-2xl font-semibold">Rs {(parseFloat(vendor.totalPOValue || "0") / 1000).toFixed(0)}K</div><div className="text-xs text-muted-foreground">Total PO Value</div></div>
      </div>

      <div className="flex gap-1 border-b">
        {([["overview", "Overview"], ["items", "Item Mapping"], ["contracts", "Rate Contracts"], ["performance", "Performance"], ["portal_users", "Portal Users"]] as const).map(([key, label]) => (
          <button key={key} onClick={() => setDetailTab(key)} className={`px-4 py-2 text-sm border-b-2 transition-colors ${detailTab === key ? "border-primary text-primary font-medium" : "border-transparent text-muted-foreground hover:text-foreground"}`}>{label}</button>
        ))}
      </div>

      {detailTab === "overview" && (
        <div className="grid grid-cols-2 gap-6">
          <div className="space-y-3">
            <h4 className="font-medium text-sm">Contact Information</h4>
            <div className="space-y-2 text-sm">
              <div className="flex justify-between"><span className="text-muted-foreground">Contact Person</span><span>{vendor.contactPerson || "-"}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Phone</span><span>{vendor.phone || "-"}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Email</span><span>{vendor.email || "-"}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Address</span><span className="text-right max-w-[200px]">{vendor.address || "-"}</span></div>
            </div>
          </div>
          <div className="space-y-3">
            <h4 className="font-medium text-sm">Business Details</h4>
            <div className="space-y-2 text-sm">
              <div className="flex justify-between"><span className="text-muted-foreground">GSTIN</span><span className="font-mono text-xs">{vendor.gstin || "-"}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">PAN</span><span className="font-mono text-xs">{vendor.pan || "-"}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Vendor Type</span><span className="capitalize">{vendor.vendorType}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Payment Terms</span><span>{vendor.paymentTerms}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Lead Time</span><span>{vendor.leadTimeDays} days</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Status</span><span className={vendor.isActive ? "text-green-700" : "text-red-600"}>{vendor.isActive ? "Active" : "Inactive"}</span></div>
            </div>
          </div>
          {perfSummary && (
            <div className="col-span-2 space-y-3">
              <h4 className="font-medium text-sm">Performance Summary</h4>
              <div className="grid grid-cols-4 gap-3">
                <div className="border rounded p-2 text-center"><div className="text-lg font-semibold text-green-700">{perfSummary.onTimePercent}%</div><div className="text-xs text-muted-foreground">On-Time Delivery</div></div>
                <div className="border rounded p-2 text-center"><div className="text-lg font-semibold text-blue-700">{perfSummary.rejectionPercent}%</div><div className="text-xs text-muted-foreground">Rejection Rate</div></div>
                <div className="border rounded p-2 text-center"><div className="text-lg font-semibold">{perfSummary.avgQualityScore}</div><div className="text-xs text-muted-foreground">Avg Quality Score</div></div>
                <div className="border rounded p-2 text-center"><div className="text-lg font-semibold">{perfSummary.avgOverallScore}</div><div className="text-xs text-muted-foreground">Avg Overall Score</div></div>
              </div>
            </div>
          )}
        </div>
      )}

      {detailTab === "items" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <p className="text-sm text-muted-foreground">{activeItems.length} items mapped</p>
            <Dialog open={showAddItem} onOpenChange={setShowAddItem}>
              <DialogTrigger asChild><Button size="sm"><Link className="h-3.5 w-3.5 mr-1" />Map Item</Button></DialogTrigger>
              <DialogContent className="max-w-md">
                <DialogHeader><DialogTitle>Map Item to Vendor</DialogTitle></DialogHeader>
                <div className="space-y-3">
                  <div><Label>Item *</Label>
                    <Select value={addItemForm.itemId?.toString() || ""} onValueChange={v => setAddItemForm({ ...addItemForm, itemId: parseInt(v) })}>
                      <SelectTrigger><SelectValue placeholder="Select item" /></SelectTrigger>
                      <SelectContent>{allItems.map((it: any) => <SelectItem key={it.id} value={it.id.toString()}>{it.itemCode} - {it.name}</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                  <div><Label>Vendor Item Code</Label><Input value={addItemForm.vendorItemCode} onChange={e => setAddItemForm({ ...addItemForm, vendorItemCode: e.target.value })} placeholder="Vendor's own code" /></div>
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={addItemForm.isPreferred} onChange={e => setAddItemForm({ ...addItemForm, isPreferred: e.target.checked })} />Mark as Preferred Vendor</label>
                  <div><Label>Remarks</Label><Input value={addItemForm.remarks} onChange={e => setAddItemForm({ ...addItemForm, remarks: e.target.value })} /></div>
                </div>
                <div className="flex justify-end gap-2 mt-4">
                  <Button variant="outline" onClick={() => setShowAddItem(false)}>Cancel</Button>
                  <Button onClick={() => addItemMut.mutate(addItemForm)} disabled={!addItemForm.itemId || addItemMut.isPending}>{addItemMut.isPending ? "Saving..." : "Map Item"}</Button>
                </div>
              </DialogContent>
            </Dialog>
          </div>
          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                <th className="p-3">Item Code</th><th className="p-3">Item Name</th><th className="p-3">Category</th>
                <th className="p-3">Vendor Code</th><th className="p-3">Preferred</th><th className="p-3">Last Supply</th><th className="p-3">Actions</th>
              </tr></thead>
              <tbody>
                {activeItems.map((vi: any) => (
                  <tr key={vi.id} className="border-b last:border-0 hover:bg-muted/30">
                    <td className="p-3 font-mono text-xs">{vi.itemCode}</td>
                    <td className="p-3 font-medium">{vi.itemName}</td>
                    <td className="p-3 text-muted-foreground text-xs">{vi.categoryName || "-"}</td>
                    <td className="p-3 font-mono text-xs">{vi.vendorItemCode || "-"}</td>
                    <td className="p-3">{vi.isPreferred ? <CheckCircle className="h-4 w-4 text-green-600" /> : <span className="text-xs text-muted-foreground">-</span>}</td>
                    <td className="p-3 text-xs">{vi.lastSupplyDate || "-"}</td>
                    <td className="p-3"><Button variant="ghost" size="sm" className="text-red-600 h-7" onClick={() => removeItemMut.mutate(vi.id)}><X className="h-3.5 w-3.5" /></Button></td>
                  </tr>
                ))}
                {activeItems.length === 0 && <tr><td colSpan={7} className="p-6 text-center text-muted-foreground">No items mapped to this vendor</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {detailTab === "contracts" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <p className="text-sm text-muted-foreground">{activeContracts.length} active, {expiredContracts.length} expired</p>
            <Dialog open={showAddContract} onOpenChange={setShowAddContract}>
              <DialogTrigger asChild><Button size="sm"><FileCheck className="h-3.5 w-3.5 mr-1" />New Contract</Button></DialogTrigger>
              <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
                <DialogHeader><DialogTitle>New Rate Contract</DialogTitle></DialogHeader>
                <div className="grid grid-cols-2 gap-4">
                  <div className="col-span-2"><Label>Contract Number *</Label><Input value={addContractForm.contractNumber} onChange={e => setAddContractForm({ ...addContractForm, contractNumber: e.target.value })} placeholder="e.g. RC-2026-020" /></div>
                  <div className="col-span-2"><Label>Item *</Label>
                    <Select value={addContractForm.itemId?.toString() || ""} onValueChange={v => setAddContractForm({ ...addContractForm, itemId: parseInt(v) })}>
                      <SelectTrigger><SelectValue placeholder="Select item" /></SelectTrigger>
                      <SelectContent>{allItems.map((it: any) => <SelectItem key={it.id} value={it.id.toString()}>{it.itemCode} - {it.name}</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                  <div><Label>Contract Rate (Rs) *</Label><Input value={addContractForm.contractRate} onChange={e => setAddContractForm({ ...addContractForm, contractRate: e.target.value })} /></div>
                  <div><Label>GST %</Label><Input value={addContractForm.gstRate} onChange={e => setAddContractForm({ ...addContractForm, gstRate: e.target.value })} /></div>
                  <div><Label>Min Order Qty</Label><Input type="number" value={addContractForm.minOrderQty} onChange={e => setAddContractForm({ ...addContractForm, minOrderQty: parseInt(e.target.value) || 1 })} /></div>
                  <div><Label>Max Order Qty</Label><Input type="number" value={addContractForm.maxOrderQty} onChange={e => setAddContractForm({ ...addContractForm, maxOrderQty: e.target.value })} /></div>
                  <div><Label>Valid From *</Label><Input type="date" value={addContractForm.validFrom} onChange={e => setAddContractForm({ ...addContractForm, validFrom: e.target.value })} /></div>
                  <div><Label>Valid To *</Label><Input type="date" value={addContractForm.validTo} onChange={e => setAddContractForm({ ...addContractForm, validTo: e.target.value })} /></div>
                  <div className="col-span-2"><Label>Terms & Conditions</Label><Textarea rows={3} value={addContractForm.termsConditions} onChange={e => setAddContractForm({ ...addContractForm, termsConditions: e.target.value })} /></div>
                </div>
                <div className="flex justify-end gap-2 mt-4">
                  <Button variant="outline" onClick={() => setShowAddContract(false)}>Cancel</Button>
                  <Button onClick={() => addContractMut.mutate({ ...addContractForm, vendorId: vendorId, maxOrderQty: addContractForm.maxOrderQty ? parseInt(addContractForm.maxOrderQty) : undefined, approvedBy: "Admin" })} disabled={!addContractForm.contractNumber || !addContractForm.itemId || !addContractForm.contractRate || !addContractForm.validFrom || !addContractForm.validTo || addContractMut.isPending}>{addContractMut.isPending ? "Saving..." : "Create Contract"}</Button>
                </div>
              </DialogContent>
            </Dialog>
          </div>
          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                <th className="p-3">Contract #</th><th className="p-3">Item</th><th className="p-3 text-right">Rate</th>
                <th className="p-3">GST %</th><th className="p-3">Order Qty</th><th className="p-3">Valid From</th><th className="p-3">Valid To</th><th className="p-3">Status</th>
              </tr></thead>
              <tbody>
                {contracts.map((c: any) => {
                  const isExpired = c.status === "expired";
                  const isExpiring = !isExpired && new Date(c.validTo) < new Date(Date.now() + 30 * 86400000);
                  return (
                    <tr key={c.id} className={`border-b last:border-0 hover:bg-muted/30 ${isExpired ? "opacity-60" : ""}`}>
                      <td className="p-3 font-mono text-xs">{c.contractNumber}</td>
                      <td className="p-3"><div className="font-medium text-xs">{c.itemName}</div><div className="text-xs text-muted-foreground">{c.itemCode}</div></td>
                      <td className="p-3 text-right font-medium">Rs {parseFloat(c.contractRate).toFixed(2)}</td>
                      <td className="p-3 text-xs">{parseFloat(c.gstRate)}%</td>
                      <td className="p-3 text-xs">{c.minOrderQty}{c.maxOrderQty ? ` - ${c.maxOrderQty}` : "+"}</td>
                      <td className="p-3 text-xs">{c.validFrom}</td>
                      <td className="p-3 text-xs">{c.validTo}</td>
                      <td className="p-3">
                        <span className={`px-1.5 py-0.5 rounded text-xs ${isExpired ? "bg-gray-100 text-gray-600" : isExpiring ? "bg-amber-100 text-amber-700" : "bg-green-100 text-green-700"}`}>
                          {isExpired ? "Expired" : isExpiring ? "Expiring Soon" : "Active"}
                        </span>
                      </td>
                    </tr>
                  );
                })}
                {contracts.length === 0 && <tr><td colSpan={8} className="p-6 text-center text-muted-foreground">No rate contracts</td></tr>}
              </tbody>
            </table>
          </div>
          {contracts.some((c: any) => c.termsConditions) && (
            <div className="space-y-2">
              <h4 className="font-medium text-sm">Contract Terms</h4>
              {contracts.filter((c: any) => c.termsConditions && c.status === "active").map((c: any) => (
                <div key={c.id} className="text-xs border rounded p-2 bg-muted/20">
                  <span className="font-medium">{c.contractNumber}</span>: {c.termsConditions}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {detailTab === "performance" && (
        <div className="space-y-4">
          {perfSummary && (
            <div className="grid grid-cols-5 gap-3">
              <div className="border rounded-lg p-3 text-center"><div className="text-xl font-semibold text-green-700">{perfSummary.onTimePercent}%</div><div className="text-xs text-muted-foreground">On-Time Delivery</div></div>
              <div className="border rounded-lg p-3 text-center"><div className="text-xl font-semibold text-blue-700">{perfSummary.rejectionPercent}%</div><div className="text-xs text-muted-foreground">Rejection Rate</div></div>
              <div className="border rounded-lg p-3 text-center"><div className="text-xl font-semibold">{perfSummary.totalOrders}</div><div className="text-xs text-muted-foreground">Total Orders</div></div>
              <div className="border rounded-lg p-3 text-center"><div className="text-xl font-semibold">{perfSummary.totalReceived.toLocaleString()}</div><div className="text-xs text-muted-foreground">Items Received</div></div>
              <div className="border rounded-lg p-3 text-center"><div className="text-xl font-semibold">Rs {(parseFloat(perfSummary.totalValue) / 100000).toFixed(1)}L</div><div className="text-xs text-muted-foreground">Total Value</div></div>
            </div>
          )}

          {perfChartData.length > 0 && (
            <div className="border rounded-lg p-4">
              <h4 className="font-medium text-sm mb-3">Performance Trend (Last {perfChartData.length} Months)</h4>
              <div className="h-[200px]">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={perfChartData} barGap={2}>
                    <XAxis dataKey="month" tick={{ fontSize: 11 }} />
                    <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} />
                    <Tooltip contentStyle={{ fontSize: 12 }} formatter={(v: any) => `${parseFloat(v).toFixed(1)}%`} />
                    <Bar dataKey="delivery" name="Delivery" fill="#3b82f6" radius={[2, 2, 0, 0]} />
                    <Bar dataKey="quality" name="Quality" fill="#22c55e" radius={[2, 2, 0, 0]} />
                    <Bar dataKey="overall" name="Overall" fill="#6366f1" radius={[2, 2, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}

          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                <th className="p-3">Period</th><th className="p-3 text-right">Orders</th><th className="p-3 text-right">On-Time</th>
                <th className="p-3 text-right">Late</th><th className="p-3 text-right">Received</th><th className="p-3 text-right">Rejected</th>
                <th className="p-3 text-right">Value</th><th className="p-3 text-right">Delivery %</th><th className="p-3 text-right">Quality %</th>
                <th className="p-3 text-right">Overall</th>
              </tr></thead>
              <tbody>
                {perfRecords.map((r: any) => (
                  <tr key={r.id} className="border-b last:border-0 hover:bg-muted/30">
                    <td className="p-3 text-xs">{["", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][r.periodMonth]} {r.periodYear}</td>
                    <td className="p-3 text-right">{r.totalOrders}</td>
                    <td className="p-3 text-right text-green-700">{r.onTimeDeliveries}</td>
                    <td className="p-3 text-right text-red-600">{r.lateDeliveries > 0 ? r.lateDeliveries : "-"}</td>
                    <td className="p-3 text-right">{r.totalItemsReceived.toLocaleString()}</td>
                    <td className="p-3 text-right text-red-600">{r.itemsRejected > 0 ? r.itemsRejected : "-"}</td>
                    <td className="p-3 text-right text-xs">Rs {(parseFloat(r.totalOrderValue) / 1000).toFixed(0)}K</td>
                    <td className="p-3 text-right"><span className={parseFloat(r.deliveryScore) >= 90 ? "text-green-700" : parseFloat(r.deliveryScore) >= 75 ? "text-amber-600" : "text-red-600"}>{parseFloat(r.deliveryScore).toFixed(1)}</span></td>
                    <td className="p-3 text-right"><span className={parseFloat(r.qualityScore) >= 99 ? "text-green-700" : "text-amber-600"}>{parseFloat(r.qualityScore).toFixed(1)}</span></td>
                    <td className="p-3 text-right font-medium">{parseFloat(r.overallScore).toFixed(1)}</td>
                  </tr>
                ))}
                {perfRecords.length === 0 && <tr><td colSpan={10} className="p-6 text-center text-muted-foreground">No performance data</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {detailTab === "portal_users" && (
        <PortalUsersPanel vendorId={vendorId} />
      )}
    </div>
  );
}

// ────────── Shortage Analysis View ──────────
function ShortageAnalysisView({ user, onBack, onIndentsCreated }: { user: any; onBack: () => void; onIndentsCreated: () => void }) {
  const [step, setStep] = useState<"analyze" | "verify">("analyze");
  const [branchFilter, setBranchFilter] = useState("all");
  const [severityFilter, setSeverityFilter] = useState("all");
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedBranches, setSelectedBranches] = useState<Record<number, boolean>>({});
  const [excludedItems, setExcludedItems] = useState<Record<string, boolean>>({});
  const [qtyOverrides, setQtyOverrides] = useState<Record<string, number>>({});
  const [priority, setPriority] = useState("normal");
  const [generating, setGenerating] = useState(false);

  const { data: analysis, isLoading } = useQuery<any>({
    queryKey: ["shortage-analysis", branchFilter],
    queryFn: () => authFetch(`${API}/inventory/shortage-analysis${branchFilter !== "all" ? `?branchId=${branchFilter}` : ""}`, {
      headers: { Authorization: `Bearer ${localStorage.getItem("hims_access_token") || ""}` },
    }).then(r => r.json()),
  });

  const branches: any[] = analysis?.branches || [];
  const totalItems = analysis?.totalItems || 0;

  const toggleBranch = (bid: number) => setSelectedBranches(prev => ({ ...prev, [bid]: !prev[bid] }));
  const toggleAllBranches = () => {
    const allSelected = branches.every(b => selectedBranches[b.branchId]);
    const next: Record<number, boolean> = {};
    branches.forEach(b => { next[b.branchId] = !allSelected; });
    setSelectedBranches(next);
  };
  const toggleExclude = (branchId: number, itemId: number) => {
    const key = `${branchId}-${itemId}`;
    setExcludedItems(prev => ({ ...prev, [key]: !prev[key] }));
  };
  const updateQty = (branchId: number, itemId: number, qty: number) => {
    setQtyOverrides(prev => ({ ...prev, [`${branchId}-${itemId}`]: Math.max(1, qty) }));
  };

  const selectedBranchList = branches.filter(b => selectedBranches[b.branchId]);
  const verifyItems = selectedBranchList.map(b => ({
    ...b,
    items: b.items.filter((it: any) => !excludedItems[`${b.branchId}-${it.itemId}`]).map((it: any) => ({
      ...it,
      adjustedQty: qtyOverrides[`${b.branchId}-${it.itemId}`] ?? it.suggestedQty,
    })),
  })).filter(b => b.items.length > 0);

  const totalSelectedItems = verifyItems.reduce((s, b) => s + b.items.length, 0);
  const totalEstCost = verifyItems.reduce((s, b) => s + b.items.reduce((si: number, it: any) => si + (it.unitCost * it.adjustedQty), 0), 0);

  const handleGenerate = async () => {
    if (verifyItems.length === 0) return;
    setGenerating(true);
    try {
      const payload = {
        requestedBy: user?.fullName || "System (Auto)",
        priority,
        branches: verifyItems.map(b => ({
          branchId: b.branchId || null,
          items: b.items.map((it: any) => ({
            itemId: it.itemId,
            requestedQty: it.adjustedQty,
            currentStock: it.currentStock,
            reorderLevel: it.reorderLevel,
          })),
        })),
      };
      const res = await authFetch(`${API}/inventory/indents/auto-generate-bulk`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${localStorage.getItem("hims_access_token") || ""}` },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (res.ok) {
        alert(`${data.indentsCreated} draft indent(s) created successfully. They are now ready for review and approval.`);
        onIndentsCreated();
      } else {
        alert(data.error || "Failed to create indents");
      }
    } catch {
      alert("Network error");
    } finally {
      setGenerating(false);
    }
  };

  if (step === "verify") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-base font-semibold">Verify & Create Draft Indents</h3>
            <p className="text-xs text-muted-foreground mt-0.5">Review items and quantities before generating indent requests</p>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => setStep("analyze")}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back to Analysis</Button>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-3">
          <div className="border rounded-lg p-3 bg-blue-50/50">
            <p className="text-xs text-muted-foreground">Branches</p>
            <p className="text-lg font-semibold">{verifyItems.length}</p>
          </div>
          <div className="border rounded-lg p-3 bg-amber-50/50">
            <p className="text-xs text-muted-foreground">Total Items</p>
            <p className="text-lg font-semibold">{totalSelectedItems}</p>
          </div>
          <div className="border rounded-lg p-3 bg-green-50/50">
            <p className="text-xs text-muted-foreground">Est. Cost</p>
            <p className="text-lg font-semibold">Rs. {totalEstCost.toLocaleString("en-IN", { maximumFractionDigits: 0 })}</p>
          </div>
        </div>

        <div className="flex items-center gap-3 border rounded-lg p-3 bg-muted/30">
          <div className="flex items-center gap-2">
            <Label className="text-xs">Priority:</Label>
            <Select value={priority} onValueChange={setPriority}>
              <SelectTrigger className="h-7 w-28 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="normal">Normal</SelectItem>
                <SelectItem value="urgent">Urgent</SelectItem>
                <SelectItem value="critical">Critical</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex-1" />
          <p className="text-xs text-muted-foreground">Requested By: {user?.fullName || "System"}</p>
        </div>

        {verifyItems.map(branch => (
          <div key={branch.branchId} className="border rounded-lg overflow-hidden">
            <div className="bg-muted/50 px-4 py-2.5 flex items-center justify-between border-b">
              <div className="flex items-center gap-2">
                <Building2 className="h-4 w-4 text-muted-foreground" />
                <span className="text-sm font-medium">{branch.branchName}</span>
                <span className="text-xs text-muted-foreground">({branch.items.length} items)</span>
              </div>
              <span className="text-xs font-medium">
                Rs. {branch.items.reduce((s: number, it: any) => s + it.unitCost * it.adjustedQty, 0).toLocaleString("en-IN", { maximumFractionDigits: 0 })}
              </span>
            </div>
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-muted-foreground border-b bg-muted/20">
                <th className="p-2.5 w-8"></th>
                <th className="p-2.5">Code</th><th className="p-2.5">Item</th>
                <th className="p-2.5 text-right">Stock</th><th className="p-2.5 text-right">Reorder</th>
                <th className="p-2.5 text-right">Shortage</th><th className="p-2.5 text-right">Order Qty</th>
                <th className="p-2.5">UoM</th><th className="p-2.5 text-right">Est. Cost</th>
              </tr></thead>
              <tbody>
                {branch.items.map((it: any) => {
                  const key = `${branch.branchId}-${it.itemId}`;
                  return (
                    <tr key={key} className="border-b last:border-0 hover:bg-muted/20">
                      <td className="p-2.5">
                        <button className="text-red-400 hover:text-red-600" onClick={() => toggleExclude(branch.branchId, it.itemId)} title="Remove">
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </td>
                      <td className="p-2.5 font-mono text-xs">{it.itemCode}</td>
                      <td className="p-2.5">{it.itemName}</td>
                      <td className={`p-2.5 text-right ${it.severity === "critical" ? "text-red-600 font-medium" : it.severity === "high" ? "text-orange-600" : ""}`}>{it.currentStock}</td>
                      <td className="p-2.5 text-right text-muted-foreground">{it.reorderLevel}</td>
                      <td className="p-2.5 text-right text-red-600">{it.shortageQty}</td>
                      <td className="p-2.5 text-right">
                        <Input type="number" value={it.adjustedQty} onChange={e => updateQty(branch.branchId, it.itemId, parseInt(e.target.value) || 1)} className="w-20 h-7 text-xs text-right ml-auto" min={1} />
                      </td>
                      <td className="p-2.5 text-muted-foreground text-xs">{it.unitOfMeasure}</td>
                      <td className="p-2.5 text-right text-xs">Rs. {(it.unitCost * it.adjustedQty).toLocaleString("en-IN", { maximumFractionDigits: 0 })}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ))}

        <div className="flex justify-end gap-2 pt-2 border-t">
          <Button variant="outline" onClick={onBack}>Cancel</Button>
          <Button onClick={handleGenerate} disabled={generating || totalSelectedItems === 0}>
            {generating ? "Creating Indents..." : `Generate ${verifyItems.length} Draft Indent(s)`}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-base font-semibold">Shortage Analysis by Branch</h3>
          <p className="text-xs text-muted-foreground mt-0.5">Items below reorder level, grouped by branch. Select branches to generate draft indent requests.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={onBack}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
        </div>
      </div>

      {isLoading ? (
        <div className="text-center py-12 text-muted-foreground">Analyzing stock levels across branches...</div>
      ) : branches.length === 0 ? (
        <div className="text-center py-12 border rounded-lg">
          <CheckCircle className="h-10 w-10 text-green-500 mx-auto mb-2" />
          <p className="font-medium">All stock levels are healthy</p>
          <p className="text-sm text-muted-foreground mt-1">No items are currently below their reorder level across any branch.</p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-4 gap-3">
            <div className="border rounded-lg p-3">
              <p className="text-xs text-muted-foreground">Branches with Shortages</p>
              <p className="text-xl font-semibold">{branches.length}</p>
            </div>
            <div className="border rounded-lg p-3">
              <p className="text-xs text-muted-foreground">Total Items Below Reorder</p>
              <p className="text-xl font-semibold text-amber-600">{totalItems}</p>
            </div>
            <div className="border rounded-lg p-3">
              <p className="text-xs text-muted-foreground">Critical Items</p>
              <p className="text-xl font-semibold text-red-600">{branches.reduce((s, b) => s + b.criticalCount, 0)}</p>
            </div>
            <div className="border rounded-lg p-3">
              <p className="text-xs text-muted-foreground">Est. Replenishment Cost</p>
              <p className="text-xl font-semibold">Rs. {branches.reduce((s, b) => s + b.estimatedCost, 0).toLocaleString("en-IN", { maximumFractionDigits: 0 })}</p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className="flex items-center gap-1.5">
              <input type="checkbox" checked={branches.every(b => selectedBranches[b.branchId])} onChange={toggleAllBranches} className="rounded" />
              <span className="text-xs text-muted-foreground">Select All</span>
            </div>
            <div className="flex-1" />
            <div className="relative">
              <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
              <Input value={searchTerm} onChange={e => setSearchTerm(e.target.value)} placeholder="Search items..." className="h-8 pl-8 w-56 text-xs" />
            </div>
            <Select value={severityFilter} onValueChange={setSeverityFilter}>
              <SelectTrigger className="h-8 w-32 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Severity</SelectItem>
                <SelectItem value="critical">Critical</SelectItem>
                <SelectItem value="high">High</SelectItem>
                <SelectItem value="medium">Medium</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-3">
            {branches.map(branch => {
              const filteredItems = branch.items.filter((it: any) => {
                if (severityFilter !== "all" && it.severity !== severityFilter) return false;
                if (searchTerm && !it.itemName?.toLowerCase().includes(searchTerm.toLowerCase()) && !it.itemCode?.toLowerCase().includes(searchTerm.toLowerCase())) return false;
                return true;
              });
              if (filteredItems.length === 0) return null;
              return (
                <div key={branch.branchId} className="border rounded-lg overflow-hidden">
                  <div className="bg-muted/50 px-4 py-2.5 flex items-center justify-between border-b cursor-pointer" onClick={() => toggleBranch(branch.branchId)}>
                    <div className="flex items-center gap-3">
                      <input type="checkbox" checked={!!selectedBranches[branch.branchId]} onChange={() => toggleBranch(branch.branchId)} onClick={e => e.stopPropagation()} className="rounded" />
                      <Building2 className="h-4 w-4 text-muted-foreground" />
                      <span className="text-sm font-medium">{branch.branchName}</span>
                      <span className="text-xs bg-muted px-1.5 py-0.5 rounded">{branch.branchCode}</span>
                    </div>
                    <div className="flex items-center gap-3">
                      {branch.criticalCount > 0 && <span className="text-xs px-1.5 py-0.5 rounded bg-red-100 text-red-700">{branch.criticalCount} critical</span>}
                      {branch.warningCount > 0 && <span className="text-xs px-1.5 py-0.5 rounded bg-amber-100 text-amber-700">{branch.warningCount} warning</span>}
                      <span className="text-xs text-muted-foreground">{filteredItems.length} items</span>
                      <span className="text-xs font-medium">Rs. {branch.estimatedCost.toLocaleString("en-IN", { maximumFractionDigits: 0 })}</span>
                    </div>
                  </div>
                  <table className="w-full text-sm">
                    <thead><tr className="text-left text-xs text-muted-foreground border-b bg-muted/20">
                      <th className="p-2.5">Code</th><th className="p-2.5">Item</th><th className="p-2.5">Severity</th>
                      <th className="p-2.5 text-right">Stock</th><th className="p-2.5 text-right">Reorder Lvl</th>
                      <th className="p-2.5 text-right">Shortage</th><th className="p-2.5 text-right">Suggested Qty</th>
                      <th className="p-2.5">UoM</th><th className="p-2.5 text-right">Est. Cost</th>
                    </tr></thead>
                    <tbody>
                      {filteredItems.map((it: any) => (
                        <tr key={it.itemId} className="border-b last:border-0 hover:bg-muted/20">
                          <td className="p-2.5 font-mono text-xs">{it.itemCode}</td>
                          <td className="p-2.5">{it.itemName}</td>
                          <td className="p-2.5">
                            <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${it.severity === "critical" ? "bg-red-100 text-red-700" : it.severity === "high" ? "bg-orange-100 text-orange-700" : "bg-yellow-100 text-yellow-700"}`}>{it.severity}</span>
                          </td>
                          <td className={`p-2.5 text-right ${it.severity === "critical" ? "text-red-600 font-medium" : it.severity === "high" ? "text-orange-600" : ""}`}>{it.currentStock}</td>
                          <td className="p-2.5 text-right text-muted-foreground">{it.reorderLevel}</td>
                          <td className="p-2.5 text-right text-red-600">{it.shortageQty}</td>
                          <td className="p-2.5 text-right font-medium">{it.suggestedQty}</td>
                          <td className="p-2.5 text-muted-foreground text-xs">{it.unitOfMeasure}</td>
                          <td className="p-2.5 text-right text-xs">Rs. {it.estimatedCost.toLocaleString("en-IN", { maximumFractionDigits: 0 })}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              );
            })}
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t">
            <Button variant="outline" onClick={onBack}>Cancel</Button>
            <Button onClick={() => setStep("verify")} disabled={selectedBranchList.length === 0}>
              Proceed to Verify ({selectedBranchList.length} branch{selectedBranchList.length !== 1 ? "es" : ""})
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

// ────────── Indents Tab ──────────
function IndentsTab() {
  const { user } = useAuth();
  const [statusFilter, setStatusFilter] = useState("all");
  const { data: indents = [] } = useFetch<any[]>(["inv-indents", statusFilter], `/inventory/indents${statusFilter !== "all" ? `?status=${statusFilter}` : ""}`);
  const { data: departments = [] } = useFetch<any[]>(["departments-list"], "/inventory/departments");
  const { data: allItems = [] } = useFetch<any[]>(["inv-items-all"], "/inventory/items");
  const { data: branches = [] } = useFetch<any[]>(["branches-list"], "/inventory/branches");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const { data: detailItems = [] } = useFetch<any[]>(["inv-indent-items", selectedId], selectedId ? `/inventory/indents/${selectedId}/items` : "");
  const [view, setView] = useState<"list" | "create" | "approve" | "consolidate" | "shortage-analysis">("list");
  const [approveIndent, setApproveIndent] = useState<any>(null);
  const [consolidateIds, setConsolidateIds] = useState<number[]>([]);
  const qc = useQueryClient();
  const { toast } = useToast();

  const [form, setForm] = useState({ departmentId: "", branchId: "", requestedBy: "", priority: "normal", remarks: "" });
  const [indentItems, setIndentItems] = useState<any[]>([]);
  const [itemSearch, setItemSearch] = useState("");
  const [showShortage, setShowShortage] = useState(false);
  const { data: shortageItems = [] } = useFetch<any[]>(["inv-shortage"], "/inventory/shortage-items");

  const [approvalComments, setApprovalComments] = useState("");
  const [rejectedReason, setRejectedReason] = useState("");
  const [approvedQtys, setApprovedQtys] = useState<Record<number, number>>({});
  const [budgetGateResult, setBudgetGateResult] = useState<any>(null);

  const approveDeptId = approveIndent?.departmentId ?? null;
  const approveBranchId = approveIndent?.branchId ?? null;
  const { data: budgetUtil, isLoading: budgetLoading, isError: budgetError } = useQuery<any>({
    queryKey: ["inv-budget-util", approveDeptId, approveBranchId],
    queryFn: () => authFetch(`${API}/inventory/budget-utilization?departmentId=${approveDeptId}${approveBranchId ? `&branchId=${approveBranchId}` : ""}`).then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }),
    enabled: view === "approve" && !!approveDeptId,
  });

  const createMutation = useMutation({
    mutationFn: async (data: any) => {
      const r = await authFetch(`${API}/inventory/indents`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
      if (!r.ok) {
        let msg = `Request failed (${r.status})`;
        try { const e = await r.json(); msg = e?.error || e?.message || msg; } catch {}
        throw new Error(msg);
      }
      return r.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["inv-indents"] }); setView("list"); setForm({ departmentId: "", branchId: "", requestedBy: "", priority: "normal", remarks: "" }); setIndentItems([]);
      toast({ title: "Indent created", description: "Your indent request has been submitted." });
    },
    onError: (err: any) => {
      toast({ title: "Failed to create indent", description: err?.message || "Unable to submit indent.", variant: "destructive" });
    },
  });

  const approveMutation = useMutation({
    mutationFn: async (payload: any) => {
      const r = await authFetch(`${API}/inventory/indents/${payload.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload.data) });
      if (!r.ok) {
        let msg = `Request failed (${r.status})`;
        try { const e = await r.json(); msg = e?.error || e?.message || msg; } catch {}
        throw new Error(msg);
      }
      return r.json();
    },
    onSuccess: (data) => {
      if (data.budgetGate === "blocked") {
        setBudgetGateResult(data);
        return;
      }
      if (data.budgetGate === "warning" && data.requiresAck) {
        setBudgetGateResult(data);
        return;
      }
      qc.invalidateQueries({ queryKey: ["inv-indents"] }); setView("list"); setApproveIndent(null); setBudgetGateResult(null);
    },
    onError: (err: any) => {
      toast({ title: "Action failed", description: err?.message || "Unable to update indent.", variant: "destructive" });
    },
  });

  const autoGenMutation = useMutation({
    mutationFn: async () => {
      const r = await authFetch(`${API}/inventory/indents/auto-generate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requestedBy: "System (Auto)", priority: "normal" }) });
      if (!r.ok) {
        let msg = `Request failed (${r.status})`;
        try { const e = await r.json(); msg = e?.error || e?.message || msg; } catch {}
        throw new Error(msg);
      }
      return r.json();
    },
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["inv-indents"] });
      if (!data.indentCreated) {
        toast({ title: "No indent generated", description: "No items are below reorder level." });
      } else {
        toast({ title: "Indent generated", description: "Auto-generated indent created successfully." });
      }
    },
    onError: (err: any) => {
      toast({ title: "Auto-generate failed", description: err?.message || "Unable to auto-generate indent.", variant: "destructive" });
    },
  });

  const addItem = (item: any) => {
    if (indentItems.find(i => i.itemId === item.itemId || i.itemId === item.id)) return;
    setIndentItems([...indentItems, {
      itemId: item.itemId || item.id,
      itemCode: item.itemCode,
      itemName: item.itemName || item.name,
      unitOfMeasure: item.unitOfMeasure,
      requestedQty: item.suggestedQty || 10,
      currentStock: item.currentStock ?? 0,
      reorderLevel: item.reorderLevel ?? 0,
    }]);
  };

  const removeItem = (itemId: number) => setIndentItems(indentItems.filter(i => i.itemId !== itemId));

  const updateItemQty = (itemId: number, qty: number) => {
    setIndentItems(indentItems.map(i => i.itemId === itemId ? { ...i, requestedQty: Math.max(1, qty) } : i));
  };

  const handleCreate = () => {
    if (!form.requestedBy || indentItems.length === 0) return;
    createMutation.mutate({
      departmentId: form.departmentId ? parseInt(form.departmentId) : undefined,
      branchId: form.branchId ? parseInt(form.branchId) : undefined,
      requestedBy: form.requestedBy,
      requestDate: new Date().toISOString().split("T")[0],
      priority: form.priority,
      remarks: form.remarks || undefined,
      items: indentItems.map(i => ({ itemId: i.itemId, requestedQty: i.requestedQty, currentStock: i.currentStock, reorderLevel: i.reorderLevel })),
    });
  };

  const handleApprove = (budgetOverride = false, budgetWarningAck = false) => {
    if (!approveIndent) return;
    const items = detailItems.map((it: any) => ({ id: it.id, approvedQty: approvedQtys[it.id] ?? it.requestedQty }));
    const data: any = { status: "approved", approvedBy: user?.fullName || "Admin", approvalComments, items, budgetOverride, budgetWarningAck };
    if (budgetOverride) {
      data.budgetOverrideBy = user?.fullName || user?.username;
      data.budgetOverrideRole = user?.role;
    }
    approveMutation.mutate({ id: approveIndent.id, data });
  };

  const handleReject = () => {
    if (!approveIndent || !rejectedReason) return;
    approveMutation.mutate({ id: approveIndent.id, data: { status: "rejected", rejectedReason } });
  };

  const handleSubmit = (id: number) => {
    approveMutation.mutate({ id, data: { status: "submitted" } });
  };

  const openApproval = (ind: any) => {
    setApproveIndent(ind);
    setSelectedId(ind.id);
    setApprovalComments("");
    setRejectedReason("");
    setApprovedQtys({});
    setView("approve");
  };

  const filteredSearchItems = allItems.filter((it: any) =>
    (it.name?.toLowerCase().includes(itemSearch.toLowerCase()) || it.itemCode?.toLowerCase().includes(itemSearch.toLowerCase()) || it.barcode?.toLowerCase().includes(itemSearch.toLowerCase())) &&
    !indentItems.find(i => i.itemId === it.id)
  ).slice(0, 8);

  const selectedIndent = indents.find((i: any) => i.id === selectedId);
  const approvedIndents = indents.filter((i: any) => i.status === "approved");

  if (view === "shortage-analysis") {
    return <ShortageAnalysisView user={user} onBack={() => setView("list")} onIndentsCreated={() => { qc.invalidateQueries({ queryKey: ["inv-indents"] }); setView("list"); }} />;
  }

  if (view === "create") {
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Create Indent / Purchase Requisition</h3>
          <Button variant="outline" size="sm" onClick={() => setView("list")}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <Label className="text-xs">Requested By *</Label>
            <Input value={form.requestedBy} onChange={e => setForm({ ...form, requestedBy: e.target.value })} placeholder="Name of requester" className="mt-1" />
          </div>
          <div>
            <Label className="text-xs">Department</Label>
            <Select value={form.departmentId} onValueChange={v => setForm({ ...form, departmentId: v })}>
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select department" /></SelectTrigger>
              <SelectContent>{departments.map((d: any) => <SelectItem key={d.id} value={String(d.id)}>{d.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Branch</Label>
            <Select value={form.branchId} onValueChange={v => setForm({ ...form, branchId: v })}>
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select branch" /></SelectTrigger>
              <SelectContent>{branches.map((b: any) => <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Priority</Label>
            <Select value={form.priority} onValueChange={v => setForm({ ...form, priority: v })}>
              <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="normal">Normal</SelectItem>
                <SelectItem value="urgent">Urgent</SelectItem>
                <SelectItem value="critical">Critical</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <div>
          <Label className="text-xs">Remarks</Label>
          <Textarea value={form.remarks} onChange={e => setForm({ ...form, remarks: e.target.value })} placeholder="Optional notes" className="mt-1" rows={2} />
        </div>

        <div className="border-t pt-4">
          <div className="flex items-center justify-between mb-3">
            <h4 className="text-sm font-semibold">Items ({indentItems.length})</h4>
            <Button variant={showShortage ? "default" : "outline"} size="sm" className="h-7 text-xs" onClick={() => setShowShortage(!showShortage)}>
              <AlertTriangle className="h-3 w-3 mr-1" />{showShortage ? "Hide" : "Show"} Low Stock Items ({shortageItems.length})
            </Button>
          </div>

          {showShortage && shortageItems.length > 0 && (
            <div className="border rounded-lg p-3 mb-4 bg-amber-50/50">
              <p className="text-xs font-medium text-amber-800 mb-2">Items below reorder level -- click to add</p>
              <div className="grid grid-cols-1 gap-1 max-h-48 overflow-y-auto">
                {shortageItems.map((si: any) => (
                  <div key={si.itemId} className="flex items-center justify-between text-xs p-2 bg-white rounded border cursor-pointer hover:bg-muted/30" onClick={() => addItem(si)}>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-muted-foreground">{si.itemCode}</span>
                      <span>{si.itemName}</span>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="text-red-600">Stock: {si.currentStock}</span>
                      <span className="text-muted-foreground">Reorder: {si.reorderLevel}</span>
                      <span className="text-green-700">Suggest: {si.suggestedQty}</span>
                      <Plus className="h-3.5 w-3.5 text-primary" />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="relative mb-3">
            <div className="flex gap-2 items-center">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                <Input value={itemSearch} onChange={e => setItemSearch(e.target.value)} placeholder="Search items or scan barcode..." className="pl-9 h-9 text-sm" />
              </div>
              <BarcodeScanner onScan={(code) => {
                const match = allItems.find((it: any) => it.barcode === code || it.itemCode === code);
                if (match) { addItem(match); }
                else { setItemSearch(code); }
              }} buttonSize="sm" buttonVariant="outline" label="Scan" />
            </div>
            {itemSearch && filteredSearchItems.length > 0 && (
              <div className="absolute z-10 w-full mt-1 bg-white border rounded-lg shadow-lg max-h-48 overflow-y-auto">
                {filteredSearchItems.map((it: any) => (
                  <div key={it.id} className="flex items-center justify-between px-3 py-2 text-xs hover:bg-muted/30 cursor-pointer border-b last:border-0" onClick={() => { addItem(it); setItemSearch(""); }}>
                    <span className="font-mono text-muted-foreground mr-2">{it.itemCode}</span>
                    <span className="flex-1">{it.name}</span>
                    <span className="text-muted-foreground ml-2">{it.unitOfMeasure}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {indentItems.length > 0 && (
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-sm">
                <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                  <th className="p-2.5">Code</th><th className="p-2.5">Item</th><th className="p-2.5 text-right">Stock</th>
                  <th className="p-2.5 text-right">Reorder Lvl</th><th className="p-2.5 text-right">Qty *</th><th className="p-2.5">UoM</th><th className="p-2.5 w-8"></th>
                </tr></thead>
                <tbody>
                  {indentItems.map(it => (
                    <tr key={it.itemId} className="border-b last:border-0">
                      <td className="p-2.5 font-mono text-xs">{it.itemCode}</td>
                      <td className="p-2.5">{it.itemName}</td>
                      <td className={`p-2.5 text-right ${it.currentStock <= it.reorderLevel ? "text-red-600 font-medium" : ""}`}>{it.currentStock}</td>
                      <td className="p-2.5 text-right text-muted-foreground">{it.reorderLevel}</td>
                      <td className="p-2.5 text-right">
                        <Input type="number" value={it.requestedQty} onChange={e => updateItemQty(it.itemId, parseInt(e.target.value) || 1)} className="w-20 h-7 text-xs text-right ml-auto" min={1} />
                      </td>
                      <td className="p-2.5 text-muted-foreground text-xs">{it.unitOfMeasure}</td>
                      <td className="p-2.5"><Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={() => removeItem(it.itemId)}><X className="h-3 w-3" /></Button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 pt-2 border-t">
          <Button variant="outline" onClick={() => setView("list")}>Cancel</Button>
          <Button onClick={handleCreate} disabled={!form.requestedBy || indentItems.length === 0 || createMutation.isPending}>
            {createMutation.isPending ? "Creating..." : "Create Indent"}
          </Button>
        </div>
      </div>
    );
  }

  if (view === "approve" && approveIndent) {
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Review Indent: {approveIndent.indentNumber}</h3>
          <Button variant="outline" size="sm" onClick={() => { setView("list"); setApproveIndent(null); }}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
        </div>

        <div className="grid grid-cols-3 gap-4 bg-muted/30 rounded-lg p-4 text-sm">
          <div><span className="text-xs text-muted-foreground block">Department</span>{approveIndent.departmentName || "N/A"}</div>
          <div><span className="text-xs text-muted-foreground block">Requested By</span>{approveIndent.requestedBy}</div>
          <div><span className="text-xs text-muted-foreground block">Date</span>{approveIndent.requestDate}</div>
          <div><span className="text-xs text-muted-foreground block">Priority</span>
            <span className={`text-xs px-1.5 py-0.5 rounded ${approveIndent.priority === "urgent" ? "bg-red-100 text-red-700" : approveIndent.priority === "critical" ? "bg-red-200 text-red-800" : "bg-gray-100"}`}>{approveIndent.priority}</span>
          </div>
          <div><span className="text-xs text-muted-foreground block">Branch</span>{approveIndent.branchName || "N/A"}</div>
          <div><span className="text-xs text-muted-foreground block">Status</span><StatusBadge status={approveIndent.status} /></div>
          {approveIndent.remarks && <div className="col-span-3"><span className="text-xs text-muted-foreground block">Remarks</span>{approveIndent.remarks}</div>}
          {approveIndent.autoGenerated && <div className="col-span-3"><span className="text-xs font-medium text-amber-700">Auto-generated indent</span></div>}
        </div>

        {approveIndent.departmentId && (
          <div className="border rounded-lg p-4 bg-white">
            <div className="flex items-center justify-between mb-3">
              <div>
                <h4 className="text-sm font-semibold flex items-center gap-2">
                  <IndianRupee className="h-4 w-4 text-muted-foreground" />
                  Department Budget Utilisation
                </h4>
                <p className="text-[11px] text-muted-foreground">
                  {approveIndent.departmentName || "Department"}{approveIndent.branchName ? ` · ${approveIndent.branchName}` : ""} · FY {budgetUtil?.financialYear || "current"}
                </p>
              </div>
            </div>
            {budgetLoading ? (
              <p className="text-xs text-muted-foreground">Loading budget data...</p>
            ) : budgetError ? (
              <p className="text-xs text-red-600">Failed to load budget utilisation.</p>
            ) : !budgetUtil?.allocations?.length ? (
              <p className="text-xs text-muted-foreground">No active budget allocation found for this department/branch in the current financial year.</p>
            ) : (
              <div className="space-y-2">
                {budgetUtil.allocations.map((a: any) => {
                  const pct = Number(a.utilizationPct) || 0;
                  const blocked = pct > 100;
                  const warn = pct > 90 && pct <= 100;
                  const tone = blocked
                    ? { bar: "bg-red-500", chip: "bg-red-100 text-red-700", row: "border-red-200 bg-red-50/40" }
                    : warn
                    ? { bar: "bg-amber-500", chip: "bg-amber-100 text-amber-800", row: "border-amber-200 bg-amber-50/40" }
                    : { bar: "bg-green-500", chip: "bg-green-100 text-green-700", row: "border-gray-200" };
                  const display = Math.min(pct, 100);
                  return (
                    <div key={a.allocationId} className={`border rounded-md p-3 ${tone.row}`}>
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-xs font-semibold">{a.budgetHead}</p>
                          <p className="text-[11px] text-muted-foreground">
                            Allocated Rs {fmtCurrency(a.allocatedAmount)} · Utilised Rs {fmtCurrency(a.utilizedAmount)} · Remaining Rs {fmtCurrency(a.remainingAmount)}
                          </p>
                        </div>
                        <span className={`text-[10px] font-medium px-2 py-0.5 rounded whitespace-nowrap ${tone.chip}`}>
                          {pct.toFixed(1)}% used{blocked ? " · BLOCKED" : warn ? " · WARNING" : ""}
                        </span>
                      </div>
                      <div className="mt-2 h-2 w-full bg-muted rounded overflow-hidden">
                        <div className={`h-full ${tone.bar}`} style={{ width: `${display}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {budgetGateResult && budgetGateResult.budgetGate === "blocked" && (
          <div className="bg-red-50 border border-red-300 rounded-lg p-4">
            <div className="flex items-start gap-2">
              <AlertTriangle className="h-5 w-5 text-red-600 mt-0.5 flex-shrink-0" />
              <div className="flex-1">
                <h4 className="text-sm font-semibold text-red-800">Budget Exceeded — Approval Blocked</h4>
                <p className="text-xs text-red-700 mt-1">{budgetGateResult.message}</p>
                <div className="mt-2 space-y-1">
                  {(budgetGateResult.blocks || []).map((b: any, i: number) => (
                    <p key={i} className="text-xs text-red-700">• {b.budgetHead}: {b.utilization.toFixed(1)}% utilized</p>
                  ))}
                  {(budgetGateResult.warnings || []).map((w: any, i: number) => (
                    <p key={i} className="text-xs text-amber-700">• {w.budgetHead}: {w.utilization.toFixed(1)}% utilized (warning)</p>
                  ))}
                </div>
                <div className="mt-3 flex gap-2">
                  <Button size="sm" variant="destructive" className="h-7 text-xs" onClick={() => handleApprove(true)}>
                    Override (Org Admin)
                  </Button>
                  <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setBudgetGateResult(null)}>
                    Cancel
                  </Button>
                </div>
              </div>
            </div>
          </div>
        )}

        {budgetGateResult && budgetGateResult.budgetGate === "warning" && (
          <div className="bg-yellow-50 border border-yellow-300 rounded-lg p-4">
            <div className="flex items-start gap-2">
              <AlertTriangle className="h-5 w-5 text-yellow-600 mt-0.5 flex-shrink-0" />
              <div className="flex-1">
                <h4 className="text-sm font-semibold text-yellow-800">Budget Warning — Confirm Approval</h4>
                <p className="text-xs text-yellow-700 mt-1">{budgetGateResult.message}</p>
                <div className="mt-2 space-y-1">
                  {(budgetGateResult.warnings || []).map((w: any, i: number) => (
                    <p key={i} className="text-xs text-yellow-700">• {w.budgetHead}: {w.utilization.toFixed(1)}% utilized</p>
                  ))}
                </div>
                {budgetGateResult.requiresAck && (
                  <div className="mt-3 flex gap-2">
                    <Button size="sm" className="h-7 text-xs bg-yellow-600 hover:bg-yellow-700 text-white" onClick={() => handleApprove(false, true)} disabled={approveMutation.isPending}>
                      {approveMutation.isPending ? "Approving..." : "Approve anyway"}
                    </Button>
                    <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setBudgetGateResult(null)} disabled={approveMutation.isPending}>
                      Cancel
                    </Button>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        <div>
          <h4 className="text-sm font-semibold mb-2">Line Items -- Set Approved Quantities</h4>
          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                <th className="p-2.5">Code</th><th className="p-2.5">Item</th><th className="p-2.5 text-right">Stock</th>
                <th className="p-2.5 text-right">Requested</th><th className="p-2.5 text-right">Approved Qty</th><th className="p-2.5">UoM</th>
              </tr></thead>
              <tbody>
                {detailItems.map((it: any) => (
                  <tr key={it.id} className="border-b last:border-0">
                    <td className="p-2.5 font-mono text-xs">{it.itemCode}</td>
                    <td className="p-2.5">{it.itemName}</td>
                    <td className="p-2.5 text-right text-muted-foreground">{it.currentStock ?? "-"}</td>
                    <td className="p-2.5 text-right">{it.requestedQty}</td>
                    <td className="p-2.5 text-right">
                      <Input type="number" value={approvedQtys[it.id] ?? it.requestedQty} onChange={e => setApprovedQtys({ ...approvedQtys, [it.id]: parseInt(e.target.value) || 0 })} className="w-20 h-7 text-xs text-right ml-auto" min={0} />
                    </td>
                    <td className="p-2.5 text-muted-foreground text-xs">{it.unitOfMeasure}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <Label className="text-xs">Approval Comments</Label>
            <Textarea value={approvalComments} onChange={e => setApprovalComments(e.target.value)} placeholder="Comments for approval..." className="mt-1" rows={3} />
          </div>
          <div>
            <Label className="text-xs">Rejection Reason (required for reject)</Label>
            <Textarea value={rejectedReason} onChange={e => setRejectedReason(e.target.value)} placeholder="Reason for rejecting this indent..." className="mt-1" rows={3} />
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-2 border-t">
          <Button variant="outline" onClick={() => { setView("list"); setApproveIndent(null); }}>Cancel</Button>
          <Button variant="destructive" onClick={handleReject} disabled={!rejectedReason || approveMutation.isPending}>
            <XCircle className="h-3.5 w-3.5 mr-1" />Reject
          </Button>
          <Button onClick={() => handleApprove(false)} disabled={approveMutation.isPending}>
            <CheckCircle className="h-3.5 w-3.5 mr-1" />{approveMutation.isPending ? "Processing..." : "Approve"}
          </Button>
        </div>
      </div>
    );
  }

  if (view === "consolidate") {
    return <ConsolidateView indents={approvedIndents} onBack={() => { setView("list"); setConsolidateIds([]); }} />;
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <p className="text-sm text-muted-foreground">{indents.length} indents</p>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="h-8 w-36 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Status</SelectItem>
              <SelectItem value="draft">Draft</SelectItem>
              <SelectItem value="submitted">Submitted</SelectItem>
              <SelectItem value="approved">Approved</SelectItem>
              <SelectItem value="rejected">Rejected</SelectItem>
              <SelectItem value="converted_to_po">Converted to PO</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => setView("shortage-analysis")}>
            <AlertTriangle className="h-3.5 w-3.5 mr-1" />Shortage Analysis
          </Button>
          {approvedIndents.length >= 2 && (
            <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => setView("consolidate")}>
              <Link className="h-3.5 w-3.5 mr-1" />Consolidate ({approvedIndents.length})
            </Button>
          )}
          <Button size="sm" className="h-8 text-xs" onClick={() => setView("create")}>
            <Plus className="h-3.5 w-3.5 mr-1" />New Indent
          </Button>
        </div>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
            <th className="p-3">Indent #</th><th className="p-3">Branch</th><th className="p-3">Department</th>
            <th className="p-3">Requested By</th><th className="p-3">Date</th><th className="p-3">Priority</th>
            <th className="p-3">Status</th><th className="p-3">Actions</th>
          </tr></thead>
          <tbody>
            {indents.length === 0 && <tr><td colSpan={8} className="p-8 text-center text-muted-foreground text-sm">No indents found</td></tr>}
            {indents.map((ind: any) => (
              <tr key={ind.id} className={`border-b last:border-0 hover:bg-muted/30 cursor-pointer ${selectedId === ind.id ? "bg-muted/40" : ""}`} onClick={() => setSelectedId(selectedId === ind.id ? null : ind.id)}>
                <td className="p-3 font-mono text-xs">
                  {ind.indentNumber}
                  {ind.autoGenerated && <span className="ml-1 text-amber-600 text-[10px]">(auto)</span>}
                </td>
                <td className="p-3 text-xs">{ind.branchName || "-"}</td>
                <td className="p-3">{ind.departmentName || "-"}</td>
                <td className="p-3">{ind.requestedBy}</td>
                <td className="p-3 text-xs">{ind.requestDate}</td>
                <td className="p-3">
                  <span className={`text-xs px-1.5 py-0.5 rounded ${ind.priority === "urgent" ? "bg-red-100 text-red-700" : ind.priority === "critical" ? "bg-red-200 text-red-800" : "bg-gray-100"}`}>{ind.priority}</span>
                </td>
                <td className="p-3"><StatusBadge status={ind.status} /></td>
                <td className="p-3">
                  <div className="flex items-center gap-1" onClick={e => e.stopPropagation()}>
                    {ind.status === "draft" && (
                      <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => handleSubmit(ind.id)}>
                        <Upload className="h-3 w-3 mr-1" />Submit
                      </Button>
                    )}
                    {ind.status === "submitted" && (
                      <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => openApproval(ind)}>
                        <Eye className="h-3 w-3 mr-1" />Review
                      </Button>
                    )}
                    {(ind.status === "draft" || ind.status === "submitted") && (
                      <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => openApproval(ind)}>
                        <Eye className="h-3 w-3" />
                      </Button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {selectedId && detailItems.length > 0 && (
        <div className="border rounded-lg p-4">
          <div className="flex items-center justify-between mb-3">
            <h4 className="text-sm font-semibold">Indent Items -- {selectedIndent?.indentNumber}</h4>
            {selectedIndent?.approvalComments && <span className="text-xs text-muted-foreground">Comments: {selectedIndent.approvalComments}</span>}
            {selectedIndent?.rejectedReason && <span className="text-xs text-red-600">Rejected: {selectedIndent.rejectedReason}</span>}
          </div>
          <table className="w-full text-sm">
            <thead><tr className="border-b text-left text-xs text-muted-foreground">
              <th className="pb-2">Code</th><th className="pb-2">Item</th><th className="pb-2 text-right">Stock</th>
              <th className="pb-2 text-right">Requested</th><th className="pb-2 text-right">Approved</th><th className="pb-2">UoM</th>
            </tr></thead>
            <tbody>
              {detailItems.map((it: any) => (
                <tr key={it.id} className="border-b last:border-0">
                  <td className="py-2 font-mono text-xs">{it.itemCode}</td>
                  <td className="py-2">{it.itemName}</td>
                  <td className="py-2 text-right text-muted-foreground">{it.currentStock ?? "-"}</td>
                  <td className="py-2 text-right">{it.requestedQty}</td>
                  <td className="py-2 text-right">{it.approvedQty ?? "-"}</td>
                  <td className="py-2 text-muted-foreground">{it.unitOfMeasure}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function ConsolidateView({ indents, onBack }: { indents: any[]; onBack: () => void }) {
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [consolidated, setConsolidated] = useState<any>(null);
  const [loading, setLoading] = useState(false);

  const toggleSelect = (id: number) => {
    setSelectedIds(prev => prev.includes(id) ? prev.filter(i => i !== id) : [...prev, id]);
    setConsolidated(null);
  };

  const handleConsolidate = async () => {
    if (selectedIds.length < 2) return;
    setLoading(true);
    try {
      const res = await authFetch(`${API}/inventory/indents/consolidate`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ indentIds: selectedIds }),
      });
      const data = await res.json();
      if (res.ok) setConsolidated(data);
    } catch { /* ignore */ }
    setLoading(false);
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <h3 className="text-base font-semibold">Consolidate Approved Indents into Purchase Order</h3>
        <Button variant="outline" size="sm" onClick={onBack}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
      </div>

      <p className="text-sm text-muted-foreground">Select 2 or more approved indents to consolidate their items into a single purchase order.</p>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
            <th className="p-3 w-10"><input type="checkbox" checked={selectedIds.length === indents.length} onChange={() => setSelectedIds(selectedIds.length === indents.length ? [] : indents.map((i: any) => i.id))} /></th>
            <th className="p-3">Indent #</th><th className="p-3">Branch</th><th className="p-3">Department</th>
            <th className="p-3">Requested By</th><th className="p-3">Date</th><th className="p-3">Priority</th>
          </tr></thead>
          <tbody>
            {indents.map((ind: any) => (
              <tr key={ind.id} className={`border-b last:border-0 hover:bg-muted/30 cursor-pointer ${selectedIds.includes(ind.id) ? "bg-blue-50" : ""}`} onClick={() => toggleSelect(ind.id)}>
                <td className="p-3"><input type="checkbox" checked={selectedIds.includes(ind.id)} onChange={() => toggleSelect(ind.id)} /></td>
                <td className="p-3 font-mono text-xs">{ind.indentNumber}</td>
                <td className="p-3 text-xs">{ind.branchName || "-"}</td>
                <td className="p-3">{ind.departmentName || "-"}</td>
                <td className="p-3">{ind.requestedBy}</td>
                <td className="p-3 text-xs">{ind.requestDate}</td>
                <td className="p-3"><span className={`text-xs px-1.5 py-0.5 rounded ${ind.priority === "urgent" ? "bg-red-100 text-red-700" : "bg-gray-100"}`}>{ind.priority}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex justify-end">
        <Button onClick={handleConsolidate} disabled={selectedIds.length < 2 || loading} size="sm">
          {loading ? "Consolidating..." : `Consolidate ${selectedIds.length} Indents`}
        </Button>
      </div>

      {consolidated && (
        <div className="border rounded-lg p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-semibold">Consolidated Items from {consolidated.indentCount} indents</h4>
            <p className="text-xs text-muted-foreground">Indents: {consolidated.indentNumbers?.join(", ")}</p>
          </div>
          <table className="w-full text-sm">
            <thead><tr className="border-b text-left text-xs text-muted-foreground">
              <th className="pb-2">Code</th><th className="pb-2">Item</th><th className="pb-2 text-right">Total Qty</th>
              <th className="pb-2">UoM</th><th className="pb-2 text-right">Unit Cost</th><th className="pb-2 text-right">Est. Total</th>
            </tr></thead>
            <tbody>
              {consolidated.items?.map((it: any) => (
                <tr key={it.itemId} className="border-b last:border-0">
                  <td className="py-2 font-mono text-xs">{it.itemCode}</td>
                  <td className="py-2">{it.itemName}</td>
                  <td className="py-2 text-right font-medium">{it.totalQty}</td>
                  <td className="py-2 text-muted-foreground">{it.unitOfMeasure}</td>
                  <td className="py-2 text-right">Rs {parseFloat(it.unitCost).toFixed(2)}</td>
                  <td className="py-2 text-right font-medium">Rs {(it.totalQty * parseFloat(it.unitCost)).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex justify-end pt-2 border-t">
            <p className="text-sm font-medium">
              Estimated Total: Rs {consolidated.items?.reduce((s: number, it: any) => s + it.totalQty * parseFloat(it.unitCost), 0).toLocaleString()}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}

// ────────── Purchase Orders Tab ──────────
function PurchaseOrdersTab() {
  const [statusFilter, setStatusFilter] = useState("all");
  const { data: pos = [] } = useFetch<any[]>(["inv-pos", statusFilter], `/inventory/purchase-orders${statusFilter !== "all" ? `?status=${statusFilter}` : ""}`);
  const { data: vendors = [] } = useFetch<any[]>(["inv-vendors"], "/inventory/vendors");
  const { data: allItems = [] } = useFetch<any[]>(["inv-items-all"], "/inventory/items");
  const { data: branches = [] } = useFetch<any[]>(["branches-list"], "/inventory/branches");
  const { data: approvedIndents = [] } = useFetch<any[]>(["inv-indents-approved"], "/inventory/indents?status=approved");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const { data: poItems = [] } = useFetch<any[]>(["inv-po-items", selectedId], selectedId ? `/inventory/purchase-orders/${selectedId}/items` : "");
  const [view, setView] = useState<"list" | "create" | "detail" | "from-indent">("list");
  const [detailPo, setDetailPo] = useState<any>(null);
  const qc = useQueryClient();

  const GST_SLABS = ["0", "5", "12", "18", "28"];

  const [form, setForm] = useState({ vendorId: "", branchId: "", expectedDeliveryDate: "", remarks: "", createdBy: "" });
  const [poLineItems, setPoLineItems] = useState<any[]>([]);
  const [itemSearch, setItemSearch] = useState("");

  const [indentForm, setIndentForm] = useState({ indentId: "", vendorId: "", expectedDeliveryDate: "", gstRate: "18", remarks: "", createdBy: "" });

  const [approvalComments, setApprovalComments] = useState("");
  const [rejectedReason, setRejectedReason] = useState("");
  const [deliveryQtys, setDeliveryQtys] = useState<Record<number, number>>({});

  const approveDeptId = view === "detail" && detailPo?.status === "draft" ? (detailPo?.departmentId ?? null) : null;
  const approveBranchId = view === "detail" && detailPo?.status === "draft" ? (detailPo?.branchId ?? null) : null;
  const { data: poBudgetUtil, isLoading: poBudgetLoading, isError: poBudgetError } = useQuery<any>({
    queryKey: ["inv-po-budget-util", approveDeptId, approveBranchId],
    queryFn: () => authFetch(`${API}/inventory/budget-utilization?departmentId=${approveDeptId}${approveBranchId ? `&branchId=${approveBranchId}` : ""}`).then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }),
    enabled: !!approveDeptId,
  });

  const createMutation = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/inventory/purchase-orders`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["inv-pos"] }); setView("list"); resetForm(); },
  });

  const fromIndentMutation = useMutation({
    mutationFn: (data: { indentId: number; payload: any }) => authFetch(`${API}/inventory/purchase-orders/from-indent/${data.indentId}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data.payload) }).then(r => { if (!r.ok) throw r.json(); return r.json(); }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["inv-pos"] }); qc.invalidateQueries({ queryKey: ["inv-indents"] }); setView("list"); },
  });

  const patchMutation = useMutation({
    mutationFn: (payload: { id: number; data: any }) => authFetch(`${API}/inventory/purchase-orders/${payload.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload.data) }).then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["inv-pos"] }); setDetailPo(null); setView("list"); },
  });

  const deliveryMutation = useMutation({
    mutationFn: (payload: { id: number; items: any[] }) => authFetch(`${API}/inventory/purchase-orders/${payload.id}/delivery`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ items: payload.items }) }).then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["inv-pos"] }); qc.invalidateQueries({ queryKey: ["inv-po-items", selectedId] }); },
  });

  const resetForm = () => {
    setForm({ vendorId: "", branchId: "", expectedDeliveryDate: "", remarks: "", createdBy: "" });
    setPoLineItems([]);
    setItemSearch("");
  };

  const addLineItem = async (item: any) => {
    if (poLineItems.find(i => i.itemId === item.id)) return;
    let unitRate = item.unitCost || "0";
    let gstRate = "18";
    let rateSource = "";
    try {
      const r = await authFetch(`${API}/inventory/rate-contracts/lookup/${item.id}`);
      const rates = await r.json();
      const vendorRate = form.vendorId ? rates.find((rc: any) => String(rc.vendor_id) === form.vendorId) : rates[0];
      if (vendorRate) { unitRate = String(vendorRate.contract_rate); gstRate = String(vendorRate.gst_rate || "18"); rateSource = vendorRate.contract_number; }
    } catch {}
    setPoLineItems([...poLineItems, {
      itemId: item.id, itemCode: item.itemCode, itemName: item.name,
      unitOfMeasure: item.unitOfMeasure, quantity: 1,
      unitRate, gstRate, rateSource,
    }]);
  };

  const removeLineItem = (itemId: number) => setPoLineItems(poLineItems.filter(i => i.itemId !== itemId));

  const updateLine = (itemId: number, field: string, value: any) => {
    setPoLineItems(poLineItems.map(i => i.itemId === itemId ? { ...i, [field]: value } : i));
  };

  const calcLine = (it: any) => {
    const lineTotal = it.quantity * parseFloat(it.unitRate || "0");
    const lineGst = lineTotal * parseFloat(it.gstRate || "18") / 100;
    return { lineTotal, lineGst, lineGrand: lineTotal + lineGst };
  };

  const totals = poLineItems.reduce((acc, it) => {
    const c = calcLine(it);
    return { sub: acc.sub + c.lineTotal, gst: acc.gst + c.lineGst, grand: acc.grand + c.lineGrand };
  }, { sub: 0, gst: 0, grand: 0 });

  const handleCreatePo = () => {
    if (!form.vendorId || poLineItems.length === 0) return;
    createMutation.mutate({
      vendorId: parseInt(form.vendorId),
      branchId: form.branchId ? parseInt(form.branchId) : undefined,
      orderDate: new Date().toISOString().split("T")[0],
      expectedDeliveryDate: form.expectedDeliveryDate || undefined,
      remarks: form.remarks || undefined,
      createdBy: form.createdBy || undefined,
      items: poLineItems.map(it => ({
        itemId: it.itemId, quantity: it.quantity,
        unitRate: String(it.unitRate), gstRate: String(it.gstRate),
      })),
    });
  };

  const handleFromIndent = () => {
    if (!indentForm.indentId || !indentForm.vendorId) return;
    fromIndentMutation.mutate({
      indentId: parseInt(indentForm.indentId),
      payload: {
        vendorId: parseInt(indentForm.vendorId),
        expectedDeliveryDate: indentForm.expectedDeliveryDate || undefined,
        gstRate: indentForm.gstRate,
        remarks: indentForm.remarks || undefined,
        createdBy: indentForm.createdBy || undefined,
      },
    });
  };

  const openDetail = (po: any) => {
    setDetailPo(po);
    setSelectedId(po.id);
    setApprovalComments("");
    setRejectedReason("");
    setDeliveryQtys({});
    setView("detail");
  };

  const handleApprove = () => {
    if (!detailPo) return;
    patchMutation.mutate({ id: detailPo.id, data: { status: "approved", approvedBy: "Admin", approvalComments: approvalComments || undefined } });
  };

  const handleReject = () => {
    if (!detailPo || !rejectedReason) return;
    patchMutation.mutate({ id: detailPo.id, data: { status: "rejected", rejectedReason } });
  };

  const handleUpdateDelivery = () => {
    if (!detailPo) return;
    const items = Object.entries(deliveryQtys).map(([id, qty]) => ({ id: parseInt(id), receivedQty: qty }));
    if (items.length === 0) return;
    deliveryMutation.mutate({ id: detailPo.id, items });
  };

  const filteredSearchItems = allItems.filter((it: any) =>
    (it.name?.toLowerCase().includes(itemSearch.toLowerCase()) || it.itemCode?.toLowerCase().includes(itemSearch.toLowerCase()) || it.barcode?.toLowerCase().includes(itemSearch.toLowerCase())) &&
    !poLineItems.find(i => i.itemId === it.id)
  ).slice(0, 8);

  if (view === "create") {
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Create Purchase Order</h3>
          <Button variant="outline" size="sm" onClick={() => { setView("list"); resetForm(); }}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <Label className="text-xs">Vendor *</Label>
            <Select value={form.vendorId} onValueChange={v => setForm({ ...form, vendorId: v })}>
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select vendor" /></SelectTrigger>
              <SelectContent>{vendors.filter((v: any) => v.isActive).map((v: any) => <SelectItem key={v.id} value={String(v.id)}>{v.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Branch</Label>
            <Select value={form.branchId} onValueChange={v => setForm({ ...form, branchId: v })}>
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select branch" /></SelectTrigger>
              <SelectContent>{branches.map((b: any) => <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Expected Delivery Date</Label>
            <Input type="date" value={form.expectedDeliveryDate} onChange={e => setForm({ ...form, expectedDeliveryDate: e.target.value })} className="mt-1" />
          </div>
          <div>
            <Label className="text-xs">Created By</Label>
            <Input value={form.createdBy} onChange={e => setForm({ ...form, createdBy: e.target.value })} placeholder="Name" className="mt-1" />
          </div>
        </div>
        <div>
          <Label className="text-xs">Remarks</Label>
          <Textarea value={form.remarks} onChange={e => setForm({ ...form, remarks: e.target.value })} rows={2} className="mt-1" />
        </div>

        <div className="border-t pt-4">
          <h4 className="text-sm font-semibold mb-3">Line Items ({poLineItems.length})</h4>

          <div className="relative mb-3">
            <div className="flex gap-2 items-center">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                <Input value={itemSearch} onChange={e => setItemSearch(e.target.value)} placeholder="Search items or scan barcode..." className="pl-9 h-9 text-sm" />
              </div>
              <BarcodeScanner onScan={(code) => {
                const match = allItems.find((it: any) => it.barcode === code || it.itemCode === code);
                if (match) { addLineItem(match); }
                else { setItemSearch(code); }
              }} buttonSize="sm" buttonVariant="outline" label="Scan" />
            </div>
            {itemSearch && filteredSearchItems.length > 0 && (
              <div className="absolute z-10 w-full mt-1 bg-white border rounded-lg shadow-lg max-h-48 overflow-y-auto">
                {filteredSearchItems.map((it: any) => (
                  <div key={it.id} className="flex items-center justify-between px-3 py-2 text-xs hover:bg-muted/30 cursor-pointer border-b last:border-0" onClick={() => { addLineItem(it); setItemSearch(""); }}>
                    <span className="font-mono text-muted-foreground mr-2">{it.itemCode}</span>
                    <span className="flex-1">{it.name}</span>
                    <span className="text-muted-foreground ml-2">{it.unitOfMeasure}</span>
                    <span className="ml-2">Rs {parseFloat(it.unitCost || "0").toFixed(2)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {poLineItems.length > 0 && (
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-sm">
                <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                  <th className="p-2.5">Code</th><th className="p-2.5">Item</th><th className="p-2.5 text-right">Qty</th>
                  <th className="p-2.5 text-right">Unit Rate</th><th className="p-2.5 text-right">GST %</th>
                  <th className="p-2.5 text-right">GST Amt</th><th className="p-2.5 text-right">Line Total</th><th className="p-2.5 w-8"></th>
                </tr></thead>
                <tbody>
                  {poLineItems.map(it => {
                    const c = calcLine(it);
                    return (
                      <tr key={it.itemId} className="border-b last:border-0">
                        <td className="p-2.5 font-mono text-xs">{it.itemCode}</td>
                        <td className="p-2.5">
                          <span>{it.itemName}</span>
                          {it.rateSource && <span className="ml-1.5 text-[9px] px-1 py-0.5 bg-green-100 text-green-700 rounded font-mono">{it.rateSource}</span>}
                        </td>
                        <td className="p-2.5 text-right">
                          <Input type="number" value={it.quantity} onChange={e => updateLine(it.itemId, "quantity", Math.max(1, parseInt(e.target.value) || 1))} className="w-20 h-7 text-xs text-right ml-auto" min={1} />
                        </td>
                        <td className="p-2.5 text-right">
                          <Input type="number" value={it.unitRate} onChange={e => updateLine(it.itemId, "unitRate", e.target.value)} className="w-24 h-7 text-xs text-right ml-auto" step="0.01" />
                        </td>
                        <td className="p-2.5 text-right">
                          <Select value={it.gstRate} onValueChange={v => updateLine(it.itemId, "gstRate", v)}>
                            <SelectTrigger className="w-20 h-7 text-xs"><SelectValue /></SelectTrigger>
                            <SelectContent>{GST_SLABS.map(s => <SelectItem key={s} value={s}>{s}%</SelectItem>)}</SelectContent>
                          </Select>
                        </td>
                        <td className="p-2.5 text-right text-xs">Rs {c.lineGst.toFixed(2)}</td>
                        <td className="p-2.5 text-right text-xs font-medium">Rs {c.lineGrand.toFixed(2)}</td>
                        <td className="p-2.5"><Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={() => removeLineItem(it.itemId)}><X className="h-3 w-3" /></Button></td>
                      </tr>
                    );
                  })}
                  <tr className="bg-muted/30 font-medium text-xs">
                    <td colSpan={5} className="p-2.5 text-right">Subtotal / GST / Grand Total</td>
                    <td className="p-2.5 text-right">Rs {totals.gst.toFixed(2)}</td>
                    <td className="p-2.5 text-right">Rs {totals.grand.toFixed(2)}</td>
                    <td></td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </div>

        {totals.grand > 100000 && (
          <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-800">
            High-value PO (Rs {totals.grand.toLocaleString()}) -- will require org_admin approval after submission.
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2 border-t">
          <Button variant="outline" onClick={() => { setView("list"); resetForm(); }}>Cancel</Button>
          <Button onClick={handleCreatePo} disabled={!form.vendorId || poLineItems.length === 0 || createMutation.isPending}>
            {createMutation.isPending ? "Creating..." : "Create PO"}
          </Button>
        </div>
      </div>
    );
  }

  if (view === "from-indent") {
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Generate PO from Approved Indent</h3>
          <Button variant="outline" size="sm" onClick={() => setView("list")}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
        </div>

        {approvedIndents.length === 0 ? (
          <div className="text-center py-8 text-muted-foreground text-sm">No approved indents available for PO generation.</div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label className="text-xs">Select Approved Indent *</Label>
                <Select value={indentForm.indentId} onValueChange={v => setIndentForm({ ...indentForm, indentId: v })}>
                  <SelectTrigger className="mt-1"><SelectValue placeholder="Select indent" /></SelectTrigger>
                  <SelectContent>
                    {approvedIndents.map((ind: any) => (
                      <SelectItem key={ind.id} value={String(ind.id)}>{ind.indentNumber} -- {ind.departmentName || "N/A"} ({ind.requestDate})</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Vendor *</Label>
                <Select value={indentForm.vendorId} onValueChange={v => setIndentForm({ ...indentForm, vendorId: v })}>
                  <SelectTrigger className="mt-1"><SelectValue placeholder="Select vendor" /></SelectTrigger>
                  <SelectContent>{vendors.filter((v: any) => v.isActive).map((v: any) => <SelectItem key={v.id} value={String(v.id)}>{v.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Expected Delivery Date</Label>
                <Input type="date" value={indentForm.expectedDeliveryDate} onChange={e => setIndentForm({ ...indentForm, expectedDeliveryDate: e.target.value })} className="mt-1" />
              </div>
              <div>
                <Label className="text-xs">Default GST Rate</Label>
                <Select value={indentForm.gstRate} onValueChange={v => setIndentForm({ ...indentForm, gstRate: v })}>
                  <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                  <SelectContent>{GST_SLABS.map(s => <SelectItem key={s} value={s}>{s}%</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Created By</Label>
                <Input value={indentForm.createdBy} onChange={e => setIndentForm({ ...indentForm, createdBy: e.target.value })} placeholder="Name" className="mt-1" />
              </div>
            </div>
            <div>
              <Label className="text-xs">Remarks</Label>
              <Textarea value={indentForm.remarks} onChange={e => setIndentForm({ ...indentForm, remarks: e.target.value })} rows={2} className="mt-1" />
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t">
              <Button variant="outline" onClick={() => setView("list")}>Cancel</Button>
              <Button onClick={handleFromIndent} disabled={!indentForm.indentId || !indentForm.vendorId || fromIndentMutation.isPending}>
                {fromIndentMutation.isPending ? "Generating..." : "Generate PO from Indent"}
              </Button>
            </div>
          </>
        )}
      </div>
    );
  }

  if (view === "detail" && detailPo) {
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">PO Detail: {detailPo.poNumber}</h3>
          <div className="flex items-center gap-2">
            <a href={`${API}/inventory/purchase-orders/${detailPo.id}/pdf`} target="_blank" rel="noopener noreferrer">
              <Button variant="outline" size="sm" className="h-8 text-xs"><Download className="h-3.5 w-3.5 mr-1" />View PDF</Button>
            </a>
            <Button variant="outline" size="sm" onClick={() => { setView("list"); setDetailPo(null); }}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
          </div>
        </div>

        <div className="grid grid-cols-4 gap-4 bg-muted/30 rounded-lg p-4 text-sm">
          <div><span className="text-xs text-muted-foreground block">Vendor</span><span className="font-medium">{detailPo.vendorName}</span></div>
          <div><span className="text-xs text-muted-foreground block">Branch</span>{detailPo.branchName || "N/A"}</div>
          <div><span className="text-xs text-muted-foreground block">Order Date</span>{detailPo.orderDate}</div>
          <div><span className="text-xs text-muted-foreground block">Delivery Date</span>{detailPo.expectedDeliveryDate || "TBD"}</div>
          <div><span className="text-xs text-muted-foreground block">Status</span><StatusBadge status={detailPo.status} /></div>
          <div><span className="text-xs text-muted-foreground block">Delivery</span>
            <span className={`text-xs px-1.5 py-0.5 rounded ${detailPo.deliveryStatus === "complete" ? "bg-green-100 text-green-700" : detailPo.deliveryStatus === "partial" ? "bg-amber-100 text-amber-700" : "bg-gray-100"}`}>{detailPo.deliveryStatus || "pending"}</span>
          </div>
          <div><span className="text-xs text-muted-foreground block">Grand Total</span><span className="font-medium">Rs {parseFloat(detailPo.grandTotal || "0").toLocaleString()}</span></div>
          {detailPo.indentNumber && <div><span className="text-xs text-muted-foreground block">From Indent</span><span className="font-mono text-xs">{detailPo.indentNumber}</span></div>}
          {detailPo.requiresHigherApproval && detailPo.status === "draft" && (
            <div className="col-span-4"><span className="text-xs font-medium text-amber-700">High-value PO -- requires org_admin approval</span></div>
          )}
          {detailPo.approvalComments && <div className="col-span-4"><span className="text-xs text-muted-foreground block">Approval Comments</span>{detailPo.approvalComments}</div>}
          {detailPo.rejectedReason && <div className="col-span-4"><span className="text-xs text-red-600 block">Rejected</span>{detailPo.rejectedReason}</div>}
        </div>

        <div>
          <h4 className="text-sm font-semibold mb-2">Line Items</h4>
          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                <th className="p-2.5">Code</th><th className="p-2.5">Item</th><th className="p-2.5 text-right">Qty</th>
                <th className="p-2.5 text-right">Rate</th><th className="p-2.5 text-right">GST %</th>
                <th className="p-2.5 text-right">GST Amt</th><th className="p-2.5 text-right">Total</th>
                <th className="p-2.5 text-right">Received</th><th className="p-2.5 text-right">Pending</th>
                {detailPo.status === "approved" && <th className="p-2.5 text-right">Update Rcvd</th>}
              </tr></thead>
              <tbody>
                {poItems.map((it: any) => (
                  <tr key={it.id} className="border-b last:border-0">
                    <td className="p-2.5 font-mono text-xs">{it.itemCode}</td>
                    <td className="p-2.5">{it.itemName}</td>
                    <td className="p-2.5 text-right">{it.quantity}</td>
                    <td className="p-2.5 text-right">Rs {parseFloat(it.unitRate).toFixed(2)}</td>
                    <td className="p-2.5 text-right">{it.gstRate}%</td>
                    <td className="p-2.5 text-right">Rs {parseFloat(it.gstAmount || "0").toFixed(2)}</td>
                    <td className="p-2.5 text-right font-medium">Rs {parseFloat(it.totalAmount).toFixed(2)}</td>
                    <td className="p-2.5 text-right">{it.receivedQty ?? 0}</td>
                    <td className={`p-2.5 text-right ${(it.pendingQty ?? 0) > 0 ? "text-amber-600" : "text-green-600"}`}>{it.pendingQty ?? 0}</td>
                    {detailPo.status === "approved" && (
                      <td className="p-2.5 text-right">
                        <Input type="number" value={deliveryQtys[it.id] ?? it.receivedQty ?? 0}
                          onChange={e => setDeliveryQtys({ ...deliveryQtys, [it.id]: Math.min(it.quantity, Math.max(0, parseInt(e.target.value) || 0)) })}
                          className="w-20 h-7 text-xs text-right ml-auto" min={0} max={it.quantity} />
                      </td>
                    )}
                  </tr>
                ))}
                <tr className="bg-muted/30 font-medium text-xs">
                  <td colSpan={5} className="p-2.5 text-right">Totals</td>
                  <td className="p-2.5 text-right">Rs {parseFloat(detailPo.gstAmount || "0").toLocaleString()}</td>
                  <td className="p-2.5 text-right">Rs {parseFloat(detailPo.grandTotal || "0").toLocaleString()}</td>
                  <td colSpan={detailPo.status === "approved" ? 3 : 2}></td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        {detailPo.status === "approved" && (
          <div className="flex justify-end">
            <Button size="sm" onClick={handleUpdateDelivery} disabled={Object.keys(deliveryQtys).length === 0 || deliveryMutation.isPending}>
              {deliveryMutation.isPending ? "Updating..." : "Update Delivery Receipt"}
            </Button>
          </div>
        )}

        {detailPo.status === "draft" && (
          <div className="border rounded-lg p-4 bg-white">
            <div className="flex items-center justify-between mb-3">
              <div>
                <h4 className="text-sm font-semibold flex items-center gap-2">
                  <IndianRupee className="h-4 w-4 text-muted-foreground" />
                  Department Budget Utilisation
                </h4>
                <p className="text-[11px] text-muted-foreground">
                  {detailPo.departmentName || (detailPo.departmentId ? "Department" : "No linked department")}{detailPo.branchName ? ` · ${detailPo.branchName}` : ""} · FY {poBudgetUtil?.financialYear || "current"}
                </p>
              </div>
            </div>
            {!detailPo.departmentId ? (
              <p className="text-xs text-muted-foreground">This PO is not linked to an indent, so no department budget can be checked.</p>
            ) : poBudgetLoading ? (
              <p className="text-xs text-muted-foreground">Loading budget data...</p>
            ) : poBudgetError ? (
              <p className="text-xs text-red-600">Failed to load budget utilisation.</p>
            ) : !poBudgetUtil?.allocations?.length ? (
              <p className="text-xs text-muted-foreground">No active budget allocation found for this department/branch in the current financial year.</p>
            ) : (
              <div className="space-y-2">
                {poBudgetUtil.allocations.map((a: any) => {
                  const pct = Number(a.utilizationPct) || 0;
                  const blocked = pct > 100;
                  const warn = pct > 90 && pct <= 100;
                  const tone = blocked
                    ? { bar: "bg-red-500", chip: "bg-red-100 text-red-700", row: "border-red-200 bg-red-50/40" }
                    : warn
                    ? { bar: "bg-amber-500", chip: "bg-amber-100 text-amber-800", row: "border-amber-200 bg-amber-50/40" }
                    : { bar: "bg-green-500", chip: "bg-green-100 text-green-700", row: "border-gray-200" };
                  const display = Math.min(pct, 100);
                  return (
                    <div key={a.allocationId} className={`border rounded-md p-3 ${tone.row}`}>
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-xs font-semibold">{a.budgetHead}</p>
                          <p className="text-[11px] text-muted-foreground">
                            Allocated Rs {fmtCurrency(a.allocatedAmount)} · Utilised Rs {fmtCurrency(a.utilizedAmount)} · Remaining Rs {fmtCurrency(a.remainingAmount)}
                          </p>
                        </div>
                        <span className={`text-[10px] font-medium px-2 py-0.5 rounded whitespace-nowrap ${tone.chip}`}>
                          {pct.toFixed(1)}% used{blocked ? " · BLOCKED" : warn ? " · WARNING" : ""}
                        </span>
                      </div>
                      <div className="mt-2 h-2 w-full bg-muted rounded overflow-hidden">
                        <div className={`h-full ${tone.bar}`} style={{ width: `${display}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {detailPo.status === "draft" && (
          <div className="space-y-3 border-t pt-4">
            <h4 className="text-sm font-semibold">Approval / Rejection</h4>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label className="text-xs">Approval Comments</Label>
                <Textarea value={approvalComments} onChange={e => setApprovalComments(e.target.value)} rows={3} className="mt-1" placeholder="Comments for approval..." />
              </div>
              <div>
                <Label className="text-xs">Rejection Reason (required for reject)</Label>
                <Textarea value={rejectedReason} onChange={e => setRejectedReason(e.target.value)} rows={3} className="mt-1" placeholder="Reason for rejecting..." />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="destructive" onClick={handleReject} disabled={!rejectedReason || patchMutation.isPending}>
                <XCircle className="h-3.5 w-3.5 mr-1" />Reject
              </Button>
              <Button onClick={handleApprove} disabled={patchMutation.isPending}>
                <CheckCircle className="h-3.5 w-3.5 mr-1" />{patchMutation.isPending ? "Processing..." : "Approve PO"}
              </Button>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <p className="text-sm text-muted-foreground">{pos.length} purchase orders</p>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="h-8 w-36 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Status</SelectItem>
              <SelectItem value="draft">Draft</SelectItem>
              <SelectItem value="approved">Approved</SelectItem>
              <SelectItem value="rejected">Rejected</SelectItem>
              <SelectItem value="cancelled">Cancelled</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-center gap-2">
          {approvedIndents.length > 0 && (
            <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => setView("from-indent")}>
              <FileCheck className="h-3.5 w-3.5 mr-1" />PO from Indent ({approvedIndents.length})
            </Button>
          )}
          <Button size="sm" className="h-8 text-xs" onClick={() => setView("create")}>
            <Plus className="h-3.5 w-3.5 mr-1" />New PO
          </Button>
        </div>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
            <th className="p-3">PO #</th><th className="p-3">Vendor</th><th className="p-3">Branch</th>
            <th className="p-3">Date</th><th className="p-3">Delivery</th>
            <th className="p-3 text-right">Grand Total</th><th className="p-3">Status</th>
            <th className="p-3">Delivery</th><th className="p-3">Source</th><th className="p-3">Actions</th>
          </tr></thead>
          <tbody>
            {pos.length === 0 && <tr><td colSpan={10} className="p-8 text-center text-muted-foreground text-sm">No purchase orders found</td></tr>}
            {pos.map((po: any) => (
              <tr key={po.id} className={`border-b last:border-0 hover:bg-muted/30 cursor-pointer ${selectedId === po.id ? "bg-muted/40" : ""}`} onClick={() => openDetail(po)}>
                <td className="p-3 font-mono text-xs">{po.poNumber}</td>
                <td className="p-3">{po.vendorName}</td>
                <td className="p-3 text-xs">{po.branchName || "-"}</td>
                <td className="p-3 text-xs">{po.orderDate}</td>
                <td className="p-3 text-xs">{po.expectedDeliveryDate || "-"}</td>
                <td className="p-3 text-right font-medium">Rs {parseFloat(po.grandTotal || "0").toLocaleString()}</td>
                <td className="p-3"><StatusBadge status={po.status} /></td>
                <td className="p-3">
                  <span className={`text-xs px-1.5 py-0.5 rounded ${po.deliveryStatus === "complete" ? "bg-green-100 text-green-700" : po.deliveryStatus === "partial" ? "bg-amber-100 text-amber-700" : "bg-gray-100"}`}>{po.deliveryStatus || "pending"}</span>
                </td>
                <td className="p-3 text-xs">{po.indentNumber ? <span className="font-mono">{po.indentNumber}</span> : <span className="text-muted-foreground">Manual</span>}</td>
                <td className="p-3" onClick={e => e.stopPropagation()}>
                  <div className="flex items-center gap-1">
                    <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => openDetail(po)}>
                      <Eye className="h-3 w-3" />
                    </Button>
                    <a href={`${API}/inventory/purchase-orders/${po.id}/pdf`} target="_blank" rel="noopener noreferrer">
                      <Button size="sm" variant="ghost" className="h-7 text-xs"><Download className="h-3 w-3" /></Button>
                    </a>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ────────── GRN Tab ──────────
function GrnTab() {
  const [statusFilter, setStatusFilter] = useState("all");
  const { data: grns = [] } = useFetch<any[]>(["inv-grn", statusFilter], `/inventory/grn${statusFilter !== "all" ? `?status=${statusFilter}` : ""}`);
  const { data: vendors = [] } = useFetch<any[]>(["inv-vendors"], "/inventory/vendors");
  const { data: allItems = [] } = useFetch<any[]>(["inv-items-all"], "/inventory/items");
  const { data: branches = [] } = useFetch<any[]>(["branches-list"], "/inventory/branches");
  const { data: approvedPos = [] } = useFetch<any[]>(["inv-approved-pos"], "/inventory/approved-pos-for-grn");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const { data: grnItems = [] } = useFetch<any[]>(["inv-grn-items", selectedId], selectedId ? `/inventory/grn/${selectedId}/items` : "");
  const [view, setView] = useState<"list" | "create" | "detail">("list");
  const [detailGrn, setDetailGrn] = useState<any>(null);
  const qc = useQueryClient();

  const [grnType, setGrnType] = useState<"manual" | "from_po">("manual");
  const [selectedPoId, setSelectedPoId] = useState("");
  const [poData, setPoData] = useState<any>(null);
  const [loadingPo, setLoadingPo] = useState(false);
  const [form, setForm] = useState({ vendorId: "", branchId: "", receivedBy: "", receiveDate: new Date().toISOString().split("T")[0], invoiceNumber: "", invoiceDate: "", invoiceAmount: "", remarks: "" });
  const [lineItems, setLineItems] = useState<any[]>([]);
  const [itemSearch, setItemSearch] = useState("");

  const createMutation = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/inventory/grn`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["inv-grn"] });
      qc.invalidateQueries({ queryKey: ["inv-pos"] });
      qc.invalidateQueries({ queryKey: ["inv-approved-pos"] });
      if (data.totalRejected > 0) alert(`GRN created with ${data.totalRejected} rejected items. Return Note: ${data.returnNoteNumber || "pending"}`);
      setView("list"); resetForm();
    },
  });

  const approveMutation = useMutation({
    mutationFn: (payload: { id: number; approvedBy: string }) => authFetch(`${API}/inventory/grn/${payload.id}/approve`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ approvedBy: payload.approvedBy }) }).then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }),
    onSuccess: (data: any) => {
      qc.invalidateQueries({ queryKey: ["inv-grn"] });
      qc.invalidateQueries({ queryKey: ["inv-stock"] });
      qc.invalidateQueries({ queryKey: ["inv-ledger"] });
      qc.invalidateQueries({ queryKey: ["grn-bill"] });
      if (data?.autoDraftedBillId) {
        alert(`GRN approved. Draft vendor bill #${data.autoDraftedBillId} created in Finance → Purchase Invoices.`);
      }
      setDetailGrn(null); setView("list");
    },
  });

  const { data: linkedBill } = useQuery<any>({
    queryKey: ["grn-bill", detailGrn?.id],
    enabled: !!detailGrn?.id,
    queryFn: () => authFetch(`${API}/finance/grns/${detailGrn.id}/draft-bill`).then(r => r.ok ? r.json() : null),
  });
  const createBillMutation = useMutation({
    mutationFn: (grnId: number) => authFetch(`${API}/finance/grns/${grnId}/draft-bill`, { method: "POST", headers: { "Content-Type": "application/json" } }).then(async r => {
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body?.error || "Failed");
      return body;
    }),
    onSuccess: (data: any) => {
      qc.invalidateQueries({ queryKey: ["grn-bill"] });
      const inv = data?.invoice || data;
      alert(`Draft bill ${inv?.system_reference || `#${inv?.id}`} ${data?.existing ? "already exists" : "created"} in Finance → Purchase Invoices.`);
    },
    onError: (e: any) => alert(e?.message || "Failed to create draft bill"),
  });

  const resetForm = () => {
    setForm({ vendorId: "", branchId: "", receivedBy: "", receiveDate: new Date().toISOString().split("T")[0], invoiceNumber: "", invoiceDate: "", invoiceAmount: "", remarks: "" });
    setLineItems([]); setSelectedPoId(""); setPoData(null); setGrnType("manual"); setItemSearch("");
  };

  const loadPoItems = async (poId: string) => {
    setSelectedPoId(poId);
    if (!poId) { setPoData(null); setLineItems([]); return; }
    setLoadingPo(true);
    try {
      const res = await authFetch(`${API}/inventory/grn/from-po/${poId}`);
      const data = await res.json();
      setPoData(data);
      setForm(f => ({ ...f, vendorId: String(data.po.vendorId), branchId: data.po.branchId ? String(data.po.branchId) : "" }));
      setLineItems(data.items.filter((it: any) => it.pendingQty > 0).map((it: any) => ({
        itemId: it.itemId, itemCode: it.itemCode, itemName: it.itemName,
        unitOfMeasure: it.unitOfMeasure, quantityReceived: it.pendingQty,
        quantityRejected: 0, unitRate: it.unitRate, mrp: "",
        batchNo: "", expiryDate: "", isExpiryTracked: it.isExpiryTracked,
        qcConditionOk: true, qcQtyMatches: true, qcExpiryValid: true, rejectionReason: "",
        orderedQty: it.orderedQty, pendingQty: it.pendingQty,
      })));
    } catch { /* ignore */ }
    setLoadingPo(false);
  };

  const addManualItem = (item: any) => {
    if (lineItems.find(i => i.itemId === item.id)) return;
    setLineItems([...lineItems, {
      itemId: item.id, itemCode: item.itemCode, itemName: item.name,
      unitOfMeasure: item.unitOfMeasure, quantityReceived: 1,
      quantityRejected: 0, unitRate: item.unitCost || "0", mrp: item.mrp || "",
      batchNo: "", expiryDate: "", isExpiryTracked: item.isExpiryTracked || false,
      qcConditionOk: true, qcQtyMatches: true, qcExpiryValid: true, rejectionReason: "",
    }]);
  };

  const removeItem = (itemId: number) => setLineItems(lineItems.filter(i => i.itemId !== itemId));
  const updateItem = (itemId: number, field: string, value: any) => {
    setLineItems(lineItems.map(i => i.itemId === itemId ? { ...i, [field]: value } : i));
  };

  const handleCreate = () => {
    if (!form.receivedBy || lineItems.length === 0 || (!form.vendorId && grnType === "manual")) return;
    const vendorId = parseInt(form.vendorId);
    createMutation.mutate({
      poId: grnType === "from_po" && selectedPoId ? parseInt(selectedPoId) : undefined,
      branchId: form.branchId ? parseInt(form.branchId) : undefined,
      vendorId, receivedBy: form.receivedBy, receiveDate: form.receiveDate,
      invoiceNumber: form.invoiceNumber || undefined,
      invoiceDate: form.invoiceDate || undefined,
      invoiceAmount: form.invoiceAmount || undefined,
      grnType, remarks: form.remarks || undefined,
      items: lineItems.map(it => ({
        itemId: it.itemId, batchNo: it.batchNo || undefined,
        expiryDate: it.expiryDate || undefined,
        quantityReceived: it.quantityReceived, quantityRejected: it.quantityRejected || 0,
        unitRate: String(it.unitRate), mrp: it.mrp || undefined,
        qcConditionOk: it.qcConditionOk, qcQtyMatches: it.qcQtyMatches,
        qcExpiryValid: it.qcExpiryValid,
        rejectionReason: it.rejectionReason || undefined,
        isExpiryTracked: it.isExpiryTracked,
      })),
    });
  };

  const openDetail = (g: any) => { setDetailGrn(g); setSelectedId(g.id); setView("detail"); };

  const filteredSearchItems = allItems.filter((it: any) =>
    (it.name?.toLowerCase().includes(itemSearch.toLowerCase()) || it.itemCode?.toLowerCase().includes(itemSearch.toLowerCase()) || it.barcode?.toLowerCase().includes(itemSearch.toLowerCase())) &&
    !lineItems.find(i => i.itemId === it.id)
  ).slice(0, 8);

  const totalRejected = lineItems.reduce((s, it) => s + (it.quantityRejected || 0), 0);
  const qcFails = lineItems.filter(it => !it.qcConditionOk || !it.qcQtyMatches || !it.qcExpiryValid);

  if (view === "create") {
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Create Goods Receipt Note</h3>
          <Button variant="outline" size="sm" onClick={() => { setView("list"); resetForm(); }}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
        </div>

        <div className="flex gap-2 mb-2">
          <button className={`px-3 py-1.5 text-xs font-medium rounded border ${grnType === "from_po" ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`} onClick={() => { setGrnType("from_po"); setLineItems([]); }}>From Purchase Order</button>
          <button className={`px-3 py-1.5 text-xs font-medium rounded border ${grnType === "manual" ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`} onClick={() => { setGrnType("manual"); setLineItems([]); setPoData(null); setSelectedPoId(""); }}>Manual Entry</button>
        </div>

        {grnType === "from_po" && (
          <div>
            <Label className="text-xs">Select Approved PO *</Label>
            <Select value={selectedPoId} onValueChange={loadPoItems}>
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select purchase order" /></SelectTrigger>
              <SelectContent>
                {approvedPos.map((po: any) => (
                  <SelectItem key={po.id} value={String(po.id)}>{po.poNumber} -- {po.vendorName} (Rs {parseFloat(po.grandTotal || "0").toLocaleString()})</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {loadingPo && <p className="text-xs text-muted-foreground mt-1">Loading PO items...</p>}
          </div>
        )}

        <div className="grid grid-cols-2 gap-4">
          {grnType === "manual" && (
            <div>
              <Label className="text-xs">Vendor *</Label>
              <Select value={form.vendorId} onValueChange={v => setForm({ ...form, vendorId: v })}>
                <SelectTrigger className="mt-1"><SelectValue placeholder="Select vendor" /></SelectTrigger>
                <SelectContent>{vendors.filter((v: any) => v.isActive).map((v: any) => <SelectItem key={v.id} value={String(v.id)}>{v.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          )}
          {grnType === "from_po" && poData && (
            <div>
              <Label className="text-xs">Vendor</Label>
              <Input value={poData.po.vendorName || ""} disabled className="mt-1" />
            </div>
          )}
          <div>
            <Label className="text-xs">Received By *</Label>
            <Input value={form.receivedBy} onChange={e => setForm({ ...form, receivedBy: e.target.value })} placeholder="Name of receiver" className="mt-1" />
          </div>
          <div>
            <Label className="text-xs">Receive Date *</Label>
            <Input type="date" value={form.receiveDate} onChange={e => setForm({ ...form, receiveDate: e.target.value })} className="mt-1" />
          </div>
          <div>
            <Label className="text-xs">Branch</Label>
            <Select value={form.branchId} onValueChange={v => setForm({ ...form, branchId: v })}>
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select branch" /></SelectTrigger>
              <SelectContent>{branches.map((b: any) => <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Invoice Number</Label>
            <Input value={form.invoiceNumber} onChange={e => setForm({ ...form, invoiceNumber: e.target.value })} className="mt-1" />
          </div>
          <div>
            <Label className="text-xs">Invoice Date</Label>
            <Input type="date" value={form.invoiceDate} onChange={e => setForm({ ...form, invoiceDate: e.target.value })} className="mt-1" />
          </div>
          <div>
            <Label className="text-xs">Invoice Amount</Label>
            <Input type="number" value={form.invoiceAmount} onChange={e => setForm({ ...form, invoiceAmount: e.target.value })} className="mt-1" step="0.01" />
          </div>
        </div>
        <div>
          <Label className="text-xs">Remarks</Label>
          <Textarea value={form.remarks} onChange={e => setForm({ ...form, remarks: e.target.value })} rows={2} className="mt-1" />
        </div>

        <div className="border-t pt-4">
          <div className="flex items-center justify-between mb-3">
            <h4 className="text-sm font-semibold">Received Items ({lineItems.length}) -- Quality Check</h4>
            {grnType === "from_po" && (
              <GrnQrScanner
                onItemScanned={(scanned) => {
                  const match = allItems.find((it: any) => it.itemCode === scanned.item_code || it.itemCode === scanned.sku_code);
                  if (match) {
                    const existing = lineItems.find(i => i.itemId === match.id);
                    if (existing) {
                      updateItem(match.id, "batchNo", scanned.batch_number || existing.batchNo);
                      updateItem(match.id, "expiryDate", scanned.expiry_date || existing.expiryDate);
                      if (scanned.dispatch_qty || scanned.quantity) {
                        updateItem(match.id, "quantityReceived", scanned.dispatch_qty || scanned.quantity || existing.quantityReceived);
                      }
                    }
                  }
                }}
                existingItems={lineItems}
                poNumber={poData?.po?.poNumber}
                vendorId={form.vendorId}
              />
            )}
          </div>

          {grnType === "manual" && (
            <div className="relative mb-3">
              <div className="flex gap-2 items-center">
                <div className="relative flex-1">
                  <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                  <Input value={itemSearch} onChange={e => setItemSearch(e.target.value)} placeholder="Search items or scan barcode..." className="pl-9 h-9 text-sm" />
                </div>
                <BarcodeScanner onScan={(code) => {
                  const match = allItems.find((it: any) => it.barcode === code || it.itemCode === code);
                  if (match) { addManualItem(match); }
                  else { setItemSearch(code); }
                }} buttonSize="sm" buttonVariant="outline" label="Scan" />
                <GrnQrScanner
                  onItemScanned={(scanned) => {
                    const match = allItems.find((it: any) => it.itemCode === scanned.item_code || it.itemCode === scanned.sku_code);
                    if (match) {
                      const existing = lineItems.find(i => i.itemId === match.id && i.batchNo === (scanned.batch_number || ""));
                      if (existing) {
                        updateItem(match.id, "quantityReceived", existing.quantityReceived + (scanned.dispatch_qty || scanned.quantity || 1));
                      } else {
                        setLineItems(prev => [...prev, {
                          itemId: match.id, itemCode: match.itemCode, itemName: match.name,
                          unitOfMeasure: match.unitOfMeasure, quantityReceived: scanned.dispatch_qty || scanned.quantity || 1,
                          quantityRejected: 0, unitRate: match.unitCost || "0", mrp: match.mrp || "",
                          batchNo: scanned.batch_number || "", expiryDate: scanned.expiry_date || "",
                          isExpiryTracked: match.isExpiryTracked || false,
                          qcConditionOk: true, qcQtyMatches: true, qcExpiryValid: true, rejectionReason: "",
                        }]);
                      }
                    }
                  }}
                  existingItems={lineItems}
                  poNumber={undefined}
                  vendorId={form.vendorId}
                />
              </div>
              {itemSearch && filteredSearchItems.length > 0 && (
                <div className="absolute z-10 w-full mt-1 bg-white border rounded-lg shadow-lg max-h-48 overflow-y-auto">
                  {filteredSearchItems.map((it: any) => (
                    <div key={it.id} className="flex items-center justify-between px-3 py-2 text-xs hover:bg-muted/30 cursor-pointer border-b last:border-0" onClick={() => { addManualItem(it); setItemSearch(""); }}>
                      <span className="font-mono text-muted-foreground mr-2">{it.itemCode}</span>
                      <span className="flex-1">{it.name}</span>
                      <span className="text-muted-foreground">{it.unitOfMeasure}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {lineItems.length > 0 && (
            <div className="border rounded-lg overflow-x-auto">
              <table className="w-full text-sm min-w-[1000px]">
                <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                  <th className="p-2">Code</th><th className="p-2">Item</th>
                  {grnType === "from_po" && <th className="p-2 text-right">Ordered</th>}
                  <th className="p-2 text-right">Rcvd Qty</th><th className="p-2 text-right">Rejected</th>
                  <th className="p-2">Batch #</th><th className="p-2">Expiry</th>
                  <th className="p-2 text-right">Rate</th><th className="p-2 text-right">MRP</th>
                  <th className="p-2 text-center">Cond.</th><th className="p-2 text-center">Qty OK</th><th className="p-2 text-center">Exp. OK</th>
                  <th className="p-2">Reject Reason</th><th className="p-2 w-8"></th>
                </tr></thead>
                <tbody>
                  {lineItems.map(it => (
                    <tr key={it.itemId} className={`border-b last:border-0 ${(!it.qcConditionOk || !it.qcQtyMatches || !it.qcExpiryValid || it.quantityRejected > 0) ? "bg-red-50/50" : ""}`}>
                      <td className="p-2 font-mono text-xs">{it.itemCode}</td>
                      <td className="p-2 text-xs">{it.itemName}</td>
                      {grnType === "from_po" && <td className="p-2 text-right text-xs text-muted-foreground">{it.orderedQty || "-"}</td>}
                      <td className="p-2 text-right">
                        <Input type="number" value={it.quantityReceived} onChange={e => updateItem(it.itemId, "quantityReceived", Math.max(0, parseInt(e.target.value) || 0))} className="w-16 h-7 text-xs text-right ml-auto" min={0} />
                      </td>
                      <td className="p-2 text-right">
                        <Input type="number" value={it.quantityRejected} onChange={e => updateItem(it.itemId, "quantityRejected", Math.max(0, parseInt(e.target.value) || 0))} className="w-16 h-7 text-xs text-right ml-auto" min={0} />
                      </td>
                      <td className="p-2">
                        <Input value={it.batchNo} onChange={e => updateItem(it.itemId, "batchNo", e.target.value)} className="w-24 h-7 text-xs" placeholder={it.isExpiryTracked ? "Required" : "Optional"} />
                      </td>
                      <td className="p-2">
                        {it.isExpiryTracked ? (
                          <Input type="date" value={it.expiryDate} onChange={e => updateItem(it.itemId, "expiryDate", e.target.value)} className="w-32 h-7 text-xs" />
                        ) : (
                          <span className="text-xs text-muted-foreground">N/A</span>
                        )}
                      </td>
                      <td className="p-2 text-right">
                        <Input type="number" value={it.unitRate} onChange={e => updateItem(it.itemId, "unitRate", e.target.value)} className="w-20 h-7 text-xs text-right ml-auto" step="0.01" />
                      </td>
                      <td className="p-2 text-right">
                        <Input type="number" value={it.mrp} onChange={e => updateItem(it.itemId, "mrp", e.target.value)} className="w-20 h-7 text-xs text-right ml-auto" step="0.01" />
                      </td>
                      <td className="p-2 text-center">
                        <input type="checkbox" checked={it.qcConditionOk} onChange={e => updateItem(it.itemId, "qcConditionOk", e.target.checked)} />
                      </td>
                      <td className="p-2 text-center">
                        <input type="checkbox" checked={it.qcQtyMatches} onChange={e => updateItem(it.itemId, "qcQtyMatches", e.target.checked)} />
                      </td>
                      <td className="p-2 text-center">
                        <input type="checkbox" checked={it.qcExpiryValid} onChange={e => updateItem(it.itemId, "qcExpiryValid", e.target.checked)} />
                      </td>
                      <td className="p-2">
                        {(it.quantityRejected > 0 || !it.qcConditionOk || !it.qcQtyMatches || !it.qcExpiryValid) && (
                          <Input value={it.rejectionReason} onChange={e => updateItem(it.itemId, "rejectionReason", e.target.value)} className="w-28 h-7 text-xs" placeholder="Reason" />
                        )}
                      </td>
                      <td className="p-2">{grnType === "manual" && <Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={() => removeItem(it.itemId)}><X className="h-3 w-3" /></Button>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {qcFails.length > 0 && (
            <div className="mt-3 bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-800">
              {qcFails.length} item(s) failed quality check. {totalRejected > 0 && `${totalRejected} items rejected -- a Return Note will be auto-generated.`}
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 pt-2 border-t">
          <Button variant="outline" onClick={() => { setView("list"); resetForm(); }}>Cancel</Button>
          <Button onClick={handleCreate} disabled={!form.receivedBy || lineItems.length === 0 || createMutation.isPending || (grnType === "manual" && !form.vendorId)}>
            {createMutation.isPending ? "Creating..." : "Create GRN"}
          </Button>
        </div>
      </div>
    );
  }

  if (view === "detail" && detailGrn) {
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold flex items-center gap-2">
            GRN Detail: {detailGrn.grnNumber}
            {linkedBill && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-100 text-blue-700" title={`Linked draft bill ${linkedBill.system_reference}`}>
                Bill: {linkedBill.system_reference}
              </span>
            )}
          </h3>
          <div className="flex items-center gap-2">
            {detailGrn.status === "complete" && !linkedBill && (
              <Button variant="outline" size="sm" className="h-8 text-xs"
                onClick={() => createBillMutation.mutate(detailGrn.id)}
                disabled={createBillMutation.isPending}>
                {createBillMutation.isPending ? "Creating..." : "Create bill from GRN"}
              </Button>
            )}
            {detailGrn.returnNoteNumber && (
              <a href={`${API}/inventory/grn/${detailGrn.id}/return-note`} target="_blank" rel="noopener noreferrer">
                <Button variant="outline" size="sm" className="h-8 text-xs text-red-600 border-red-200"><Download className="h-3.5 w-3.5 mr-1" />Return Note</Button>
              </a>
            )}
            <Button variant="outline" size="sm" onClick={() => { setView("list"); setDetailGrn(null); }}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
          </div>
        </div>

        <div className="grid grid-cols-4 gap-4 bg-muted/30 rounded-lg p-4 text-sm">
          <div><span className="text-xs text-muted-foreground block">Vendor</span><span className="font-medium">{detailGrn.vendorName}</span></div>
          <div><span className="text-xs text-muted-foreground block">Branch</span>{detailGrn.branchName || "N/A"}</div>
          <div><span className="text-xs text-muted-foreground block">Received By</span>{detailGrn.receivedBy}</div>
          <div><span className="text-xs text-muted-foreground block">Receive Date</span>{detailGrn.receiveDate}</div>
          <div><span className="text-xs text-muted-foreground block">PO</span>{detailGrn.poNumber ? <span className="font-mono text-xs">{detailGrn.poNumber}</span> : "Manual"}</div>
          <div><span className="text-xs text-muted-foreground block">Invoice</span>{detailGrn.invoiceNumber || "N/A"}{detailGrn.invoiceDate ? ` (${detailGrn.invoiceDate})` : ""}</div>
          <div><span className="text-xs text-muted-foreground block">Status</span><StatusBadge status={detailGrn.status} /></div>
          <div><span className="text-xs text-muted-foreground block">QC Status</span>
            <span className={`text-xs px-1.5 py-0.5 rounded ${detailGrn.qcStatus === "passed" ? "bg-green-100 text-green-700" : detailGrn.qcStatus === "failed" ? "bg-red-100 text-red-700" : "bg-gray-100"}`}>{detailGrn.qcStatus || "pending"}</span>
          </div>
          {detailGrn.returnNoteNumber && <div className="col-span-2"><span className="text-xs text-muted-foreground block">Return Note</span><span className="font-mono text-xs text-red-600">{detailGrn.returnNoteNumber}</span></div>}
          {detailGrn.approvedBy && <div className="col-span-2"><span className="text-xs text-muted-foreground block">Approved By</span>{detailGrn.approvedBy} ({detailGrn.approvedAt ? new Date(detailGrn.approvedAt).toLocaleDateString() : ""})</div>}
          {detailGrn.remarks && <div className="col-span-4"><span className="text-xs text-muted-foreground block">Remarks</span>{detailGrn.remarks}</div>}
        </div>

        <div>
          <h4 className="text-sm font-semibold mb-2">Received Items</h4>
          <div className="border rounded-lg overflow-x-auto">
            <table className="w-full text-sm min-w-[900px]">
              <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                <th className="p-2.5">Code</th><th className="p-2.5">Item</th><th className="p-2.5">Batch</th>
                <th className="p-2.5">Expiry</th><th className="p-2.5 text-right">Received</th>
                <th className="p-2.5 text-right">Rejected</th><th className="p-2.5 text-right">Accepted</th>
                <th className="p-2.5 text-right">Rate</th><th className="p-2.5 text-right">MRP</th>
                <th className="p-2.5 text-center">Cond.</th><th className="p-2.5 text-center">Qty</th><th className="p-2.5 text-center">Exp.</th>
                <th className="p-2.5">Reason</th>
              </tr></thead>
              <tbody>
                {grnItems.map((it: any) => (
                  <tr key={it.id} className={`border-b last:border-0 ${(it.quantityRejected > 0 || !it.qcConditionOk || !it.qcQtyMatches || !it.qcExpiryValid) ? "bg-red-50/30" : ""}`}>
                    <td className="p-2.5 font-mono text-xs">{it.itemCode}</td>
                    <td className="p-2.5">{it.itemName}</td>
                    <td className="p-2.5 text-xs">{it.batchNo || "-"}</td>
                    <td className="p-2.5 text-xs">{it.expiryDate || "-"}</td>
                    <td className="p-2.5 text-right">{it.quantityReceived}</td>
                    <td className={`p-2.5 text-right ${it.quantityRejected > 0 ? "text-red-600 font-medium" : ""}`}>{it.quantityRejected}</td>
                    <td className="p-2.5 text-right font-medium">{it.quantityAccepted}</td>
                    <td className="p-2.5 text-right">Rs {parseFloat(it.unitRate).toFixed(2)}</td>
                    <td className="p-2.5 text-right">{it.mrp ? `Rs ${parseFloat(it.mrp).toFixed(2)}` : "-"}</td>
                    <td className="p-2.5 text-center">{it.qcConditionOk ? <CheckCircle className="h-3.5 w-3.5 text-green-600 mx-auto" /> : <XCircle className="h-3.5 w-3.5 text-red-600 mx-auto" />}</td>
                    <td className="p-2.5 text-center">{it.qcQtyMatches ? <CheckCircle className="h-3.5 w-3.5 text-green-600 mx-auto" /> : <XCircle className="h-3.5 w-3.5 text-red-600 mx-auto" />}</td>
                    <td className="p-2.5 text-center">{it.qcExpiryValid ? <CheckCircle className="h-3.5 w-3.5 text-green-600 mx-auto" /> : <XCircle className="h-3.5 w-3.5 text-red-600 mx-auto" />}</td>
                    <td className="p-2.5 text-xs text-red-600">{it.rejectionReason || ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {(detailGrn.status === "pending" || detailGrn.status === "partial") && (
          <div className="flex justify-end gap-2 border-t pt-4">
            <Button onClick={() => approveMutation.mutate({ id: detailGrn.id, approvedBy: "Admin" })} disabled={approveMutation.isPending}>
              <CheckCircle className="h-3.5 w-3.5 mr-1" />{approveMutation.isPending ? "Approving..." : "Approve GRN (Update Stock)"}
            </Button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <p className="text-sm text-muted-foreground">{grns.length} goods received notes</p>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="h-8 w-36 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Status</SelectItem>
              <SelectItem value="pending">Pending</SelectItem>
              <SelectItem value="partial">Partial</SelectItem>
              <SelectItem value="complete">Complete</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Button size="sm" className="h-8 text-xs" onClick={() => setView("create")}>
          <Plus className="h-3.5 w-3.5 mr-1" />New GRN
        </Button>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
            <th className="p-3">GRN #</th><th className="p-3">PO #</th><th className="p-3">Vendor</th><th className="p-3">Branch</th>
            <th className="p-3">Received By</th><th className="p-3">Date</th><th className="p-3">Invoice</th>
            <th className="p-3">QC</th><th className="p-3">Status</th><th className="p-3">Actions</th>
          </tr></thead>
          <tbody>
            {grns.length === 0 && <tr><td colSpan={10} className="p-8 text-center text-muted-foreground text-sm">No GRN records</td></tr>}
            {grns.map((g: any) => (
              <tr key={g.id} className="border-b last:border-0 hover:bg-muted/30 cursor-pointer" onClick={() => openDetail(g)}>
                <td className="p-3 font-mono text-xs">{g.grnNumber}</td>
                <td className="p-3 font-mono text-xs">{g.poNumber || <span className="text-muted-foreground">Manual</span>}</td>
                <td className="p-3">{g.vendorName}</td>
                <td className="p-3 text-xs">{g.branchName || "-"}</td>
                <td className="p-3">{g.receivedBy}</td>
                <td className="p-3 text-xs">{g.receiveDate}</td>
                <td className="p-3 text-xs">{g.invoiceNumber || "-"}{g.invoiceAmount ? ` (Rs ${parseFloat(g.invoiceAmount).toLocaleString()})` : ""}</td>
                <td className="p-3">
                  <span className={`text-xs px-1.5 py-0.5 rounded ${g.qcStatus === "passed" ? "bg-green-100 text-green-700" : g.qcStatus === "failed" ? "bg-red-100 text-red-700" : "bg-gray-100"}`}>{g.qcStatus || "pending"}</span>
                </td>
                <td className="p-3"><StatusBadge status={g.status} /></td>
                <td className="p-3" onClick={e => e.stopPropagation()}>
                  <div className="flex items-center gap-1">
                    <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => openDetail(g)}><Eye className="h-3 w-3" /></Button>
                    {g.returnNoteNumber && (
                      <a href={`${API}/inventory/grn/${g.id}/return-note`} target="_blank" rel="noopener noreferrer">
                        <Button size="sm" variant="ghost" className="h-7 text-xs text-red-600"><Download className="h-3 w-3" /></Button>
                      </a>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ────────── Stock Ledger Tab ──────────
function StockLedgerTab() {
  const [view, setView] = useState<"balance" | "ledger" | "issue" | "issue-list" | "issue-detail" | "adjust" | "adjust-list" | "adjust-detail" | "item-detail" | "return-list" | "return-create" | "return-detail">("balance");
  const [search, setSearch] = useState("");
  const [lowOnly, setLowOnly] = useState(false);
  const [expiringOnly, setExpiringOnly] = useState(false);
  const [branchFilter, setBranchFilter] = useState("");
  const [ledgerItemId, setLedgerItemId] = useState("");
  const [ledgerTxnType, setLedgerTxnType] = useState("all");
  const [ledgerFrom, setLedgerFrom] = useState("");
  const [ledgerTo, setLedgerTo] = useState("");
  const [selectedItemId, setSelectedItemId] = useState<number | null>(null);

  const { data: branches = [] } = useFetch<any[]>(["branches-list"], "/inventory/branches");
  const { data: allItems = [] } = useFetch<any[]>(["inv-items-all"], "/inventory/items");
  const { data: departments = [] } = useFetch<any[]>(["inv-departments"], "/inventory/departments");
  const qc = useQueryClient();

  const balanceParams = new URLSearchParams();
  if (search) balanceParams.set("search", search);
  if (lowOnly) balanceParams.set("lowStock", "true");
  if (expiringOnly) balanceParams.set("expiring", "true");
  if (branchFilter) balanceParams.set("branchId", branchFilter);

  const { data: stock = [] } = useFetch<any[]>(["inv-stock", search, lowOnly, expiringOnly, branchFilter], `/inventory/stock?${balanceParams}`);
  const { data: summary } = useFetch<any>(["inv-stock-summary", branchFilter], `/inventory/stock/summary${branchFilter ? `?branchId=${branchFilter}` : ""}`);

  const ledgerParams = new URLSearchParams();
  if (ledgerItemId) ledgerParams.set("itemId", ledgerItemId);
  if (ledgerTxnType !== "all") ledgerParams.set("type", ledgerTxnType);
  if (ledgerFrom) ledgerParams.set("from", ledgerFrom);
  if (ledgerTo) ledgerParams.set("to", ledgerTo);
  if (branchFilter) ledgerParams.set("branchId", branchFilter);
  const { data: ledger = [] } = useFetch<any[]>(["inv-ledger", ledgerItemId, ledgerTxnType, ledgerFrom, ledgerTo, branchFilter], `/inventory/stock-ledger?${ledgerParams}`);

  const { data: itemDetail } = useFetch<any>(["inv-item-detail", selectedItemId], selectedItemId ? `/inventory/stock/item/${selectedItemId}` : "");

  const [issueForm, setIssueForm] = useState({ departmentId: "", issuedBy: "", issueDate: new Date().toISOString().split("T")[0], remarks: "", issueType: "department" as "department" | "patient" | "counter_sale", patientId: "", patientName: "", saleId: "", manualOverride: false, overrideReason: "" });
  const [issueItems, setIssueItems] = useState<{ itemId: number; itemName: string; qty: number; batchNo: string }[]>([]);
  const [issueSearch, setIssueSearch] = useState("");
  const [patientSearch, setPatientSearch] = useState("");
  const [patientResults, setPatientResults] = useState<any[]>([]);
  const [issueDetailView, setIssueDetailView] = useState<any>(null);

  const { data: issues = [] } = useFetch<any[]>(["inv-issues"], "/inventory/issues");

  const searchPatients = async (q: string) => {
    setPatientSearch(q);
    if (q.length < 2) { setPatientResults([]); return; }
    try {
      const r = await authFetch(`${API}/inventory/patients/search?q=${encodeURIComponent(q)}`);
      const data = await r.json();
      setPatientResults(data);
    } catch { setPatientResults([]); }
  };

  const issueMutation = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/inventory/issue`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => { if (!r.ok) return r.json().then(e => { throw new Error(e.error); }); return r.json(); }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["inv-stock"] });
      qc.invalidateQueries({ queryKey: ["inv-ledger"] });
      qc.invalidateQueries({ queryKey: ["inv-stock-summary"] });
      qc.invalidateQueries({ queryKey: ["inv-issues"] });
      setView("issue-list"); resetIssueForm();
    },
    onError: (err: any) => alert(err.message),
  });

  const resetIssueForm = () => {
    setIssueForm({ departmentId: "", issuedBy: "", issueDate: new Date().toISOString().split("T")[0], remarks: "", issueType: "department", patientId: "", patientName: "", saleId: "", manualOverride: false, overrideReason: "" });
    setIssueItems([]); setIssueSearch(""); setPatientSearch(""); setPatientResults([]);
  };

  const { data: deptReturns = [] } = useFetch<any[]>(["inv-dept-returns"], "/inventory/returns");
  const [returnDetailView, setReturnDetailView] = useState<any>(null);
  const [returnForm, setReturnForm] = useState({ departmentId: "", returnedBy: "", receivedBy: "", returnDate: new Date().toISOString().split("T")[0], remarks: "", issueNoteId: "" });
  const [returnItems, setReturnItems] = useState<{ itemId: number; itemName: string; issuedQty: number; returnQty: number; batchNo: string; expiryDate: string; unitCost: string; condition: string }[]>([]);
  const [returnIssueSearch, setReturnIssueSearch] = useState("");
  const [returnItemSearch, setReturnItemSearch] = useState("");

  const loadReturnableItems = async (issueId: string) => {
    try {
      const r = await authFetch(`${API}/inventory/issues/${issueId}/returnable`);
      const data = await r.json();
      if (data.returnable) {
        setReturnItems(data.returnable.map((it: any) => ({
          itemId: it.itemId, itemName: it.itemName || `Item #${it.itemId}`,
          issuedQty: it.issuedQty, returnQty: Math.min(1, it.maxReturn),
          batchNo: it.batchNo || "", expiryDate: it.expiryDate || "",
          unitCost: it.unitCost || "0", condition: "good",
        })));
        if (data.issue?.departmentId) setReturnForm(f => ({ ...f, departmentId: String(data.issue.departmentId) }));
        if (data.issue?.branchId) setBranchFilter(String(data.issue.branchId));
      }
    } catch { /* ignore */ }
  };

  const returnMutation = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/inventory/returns`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => { if (!r.ok) return r.json().then(e => { throw new Error(e.error); }); return r.json(); }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["inv-dept-returns"] });
      qc.invalidateQueries({ queryKey: ["inv-stock"] });
      qc.invalidateQueries({ queryKey: ["inv-ledger"] });
      qc.invalidateQueries({ queryKey: ["inv-stock-summary"] });
      setView("return-list");
      setReturnForm({ departmentId: "", returnedBy: "", receivedBy: "", returnDate: new Date().toISOString().split("T")[0], remarks: "", issueNoteId: "" });
      setReturnItems([]);
    },
    onError: (err: any) => alert(err.message),
  });

  const returnApproveMutation = useMutation({
    mutationFn: ({ id, approvedBy, receivedBy }: { id: number; approvedBy: string; receivedBy?: string }) =>
      authFetch(`${API}/inventory/returns/${id}/approve`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ approvedBy, receivedBy }) }).then(r => { if (!r.ok) return r.json().then(e => { throw new Error(e.error); }); return r.json(); }),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["inv-dept-returns"] });
      qc.invalidateQueries({ queryKey: ["inv-stock"] });
      qc.invalidateQueries({ queryKey: ["inv-ledger"] });
      setReturnDetailView(data);
    },
    onError: (err: any) => alert(err.message),
  });

  const returnRejectMutation = useMutation({
    mutationFn: ({ id, approvedBy, remarks }: { id: number; approvedBy: string; remarks?: string }) =>
      authFetch(`${API}/inventory/returns/${id}/reject`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ approvedBy, remarks }) }).then(r => { if (!r.ok) return r.json().then(e => { throw new Error(e.error); }); return r.json(); }),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["inv-dept-returns"] });
      setReturnDetailView(data);
    },
    onError: (err: any) => alert(err.message),
  });

  const POSITIVE_REASONS = [
    { code: "stock_found", label: "Stock Found" },
    { code: "customer_return", label: "Customer Return" },
    { code: "patient_return", label: "Patient Return" },
    { code: "count_correction_up", label: "Count Correction (Increase)" },
    { code: "transfer_in_manual", label: "Manual Transfer In" },
    { code: "opening_balance", label: "Opening Balance" },
    { code: "other_positive", label: "Other (Positive)" },
  ];
  const NEGATIVE_REASONS = [
    { code: "breakage", label: "Breakage" },
    { code: "damage", label: "Damage" },
    { code: "expiry_writeoff", label: "Short Expiry Write-off" },
    { code: "theft_loss", label: "Theft / Loss" },
    { code: "count_correction_down", label: "Count Correction (Decrease)" },
    { code: "spillage", label: "Spillage" },
    { code: "quality_reject", label: "Quality Reject" },
    { code: "other_negative", label: "Other (Negative)" },
  ];

  const [adjustForm, setAdjustForm] = useState({
    itemId: "", batchNo: "", adjustmentType: "positive" as "positive" | "negative",
    adjustmentQty: "", reasonCode: "", reasonDetail: "", adjustedBy: "", authorizedBy: "",
    adjustmentDate: new Date().toISOString().split("T")[0],
  });
  const resetAdjustForm = () => setAdjustForm({ itemId: "", batchNo: "", adjustmentType: "positive", adjustmentQty: "", reasonCode: "", reasonDetail: "", adjustedBy: "", authorizedBy: "", adjustmentDate: new Date().toISOString().split("T")[0] });

  const { data: adjustments = [] } = useFetch<any[]>(["inv-adjustments"], "/inventory/adjustments");
  const [adjDetailView, setAdjDetailView] = useState<any>(null);

  const adjustMutation = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/inventory/stock/adjust`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => { if (!r.ok) return r.json().then(e => { throw new Error(e.error); }); return r.json(); }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["inv-adjustments"] });
      setView("adjust-list"); resetAdjustForm();
    },
    onError: (err: any) => alert(err.message),
  });

  const adjActionMutation = useMutation({
    mutationFn: ({ id, action, payload }: { id: number; action: string; payload: any }) =>
      authFetch(`${API}/inventory/adjustments/${id}/${action}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }).then(r => { if (!r.ok) return r.json().then(e => { throw new Error(e.error); }); return r.json(); }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["inv-adjustments"] });
      qc.invalidateQueries({ queryKey: ["inv-stock"] });
      qc.invalidateQueries({ queryKey: ["inv-ledger"] });
      qc.invalidateQueries({ queryKey: ["inv-stock-summary"] });
      setAdjDetailView(null); setView("adjust-list");
    },
    onError: (err: any) => alert(err.message),
  });

  const openItemDetail = (itemId: number) => { setSelectedItemId(itemId); setView("item-detail"); };

  const filteredIssueItems = allItems.filter((it: any) =>
    (it.name?.toLowerCase().includes(issueSearch.toLowerCase()) || it.itemCode?.toLowerCase().includes(issueSearch.toLowerCase()) || it.barcode?.toLowerCase().includes(issueSearch.toLowerCase())) &&
    !issueItems.find(i => i.itemId === it.id)
  ).slice(0, 8);

  if (view === "issue-list") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-base font-semibold">Issuance History</h3>
            <span className="text-xs text-muted-foreground">({issues.length} records)</span>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => setView("balance")}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
            <Button size="sm" className="h-8 text-xs" onClick={() => { resetIssueForm(); setView("issue"); }}><Plus className="h-3.5 w-3.5 mr-1" />New Issue</Button>
          </div>
        </div>
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
              <th className="p-2.5">Issue #</th><th className="p-2.5">Type</th><th className="p-2.5">Date</th><th className="p-2.5">Department / Patient</th><th className="p-2.5">Branch</th><th className="p-2.5 text-right">Items</th><th className="p-2.5">Status</th>
            </tr></thead>
            <tbody>
              {issues.length === 0 ? <tr><td colSpan={7} className="p-6 text-center text-muted-foreground text-sm">No issue notes found</td></tr> :
                issues.map((iss: any) => (
                  <tr key={iss.id} className="border-b last:border-0 hover:bg-muted/20 cursor-pointer" onClick={() => { setIssueDetailView(iss); setView("issue-detail"); }}>
                    <td className="p-2.5 font-mono text-xs font-medium">{iss.issueNumber}</td>
                    <td className="p-2.5"><span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${iss.issueType === "patient" ? "bg-purple-100 text-purple-800" : iss.issueType === "counter_sale" ? "bg-amber-100 text-amber-800" : "bg-blue-100 text-blue-800"}`}>{iss.issueType === "counter_sale" ? "Counter Sale" : iss.issueType === "patient" ? "Patient" : "Department"}</span></td>
                    <td className="p-2.5 text-xs">{iss.issueDate ? new Date(iss.issueDate).toLocaleDateString() : "--"}</td>
                    <td className="p-2.5 text-xs">{iss.patientName || iss.departmentName || "--"}</td>
                    <td className="p-2.5 text-xs">{iss.branchName || "--"}</td>
                    <td className="p-2.5 text-right text-xs">{(iss.items || []).length}</td>
                    <td className="p-2.5"><span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${iss.status === "approved" ? "bg-green-100 text-green-800" : iss.status === "rejected" ? "bg-red-100 text-red-800" : "bg-yellow-100 text-yellow-800"}`}>{iss.status || "issued"}</span></td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (view === "issue-detail" && issueDetailView) {
    const iss = issueDetailView;
    const items = (iss.items || []) as any[];
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Issue Note: {iss.issueNumber}</h3>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => window.open(`${API}/inventory/issues/${iss.id}/print`, "_blank")}><Printer className="h-3.5 w-3.5 mr-1" />Print</Button>
            <Button variant="outline" size="sm" onClick={() => setView("issue-list")}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
          </div>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 bg-muted/30 rounded-lg p-4 text-xs">
          <div><span className="text-muted-foreground">Type</span><p className="font-medium mt-0.5">{iss.issueType === "counter_sale" ? "Counter Sale" : iss.issueType === "patient" ? "Patient" : "Department"}</p></div>
          <div><span className="text-muted-foreground">Date</span><p className="font-medium mt-0.5">{iss.issueDate ? new Date(iss.issueDate).toLocaleDateString() : "--"}</p></div>
          <div><span className="text-muted-foreground">{iss.issueType === "patient" ? "Patient" : "Department"}</span><p className="font-medium mt-0.5">{iss.patientName || iss.departmentName || "--"}{iss.patientMrn ? ` (MRN: ${iss.patientMrn})` : ""}</p></div>
          <div><span className="text-muted-foreground">Branch</span><p className="font-medium mt-0.5">{iss.branchName || "--"}</p></div>
          <div><span className="text-muted-foreground">Issued By</span><p className="font-medium mt-0.5">{iss.issuedBy}</p></div>
          <div><span className="text-muted-foreground">Status</span><p className="font-medium mt-0.5">{iss.status || "issued"}</p></div>
          {iss.saleId && <div><span className="text-muted-foreground">Sale ID</span><p className="font-medium mt-0.5">{iss.saleId}</p></div>}
          {iss.manualOverride && <div><span className="text-muted-foreground">Manual Override</span><p className="font-medium mt-0.5 text-amber-700">Yes - {iss.overrideReason}</p></div>}
        </div>
        {iss.remarks && <div className="bg-muted/20 rounded-lg p-3 text-xs"><span className="text-muted-foreground">Remarks:</span> {iss.remarks}</div>}
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
              <th className="p-2.5">#</th><th className="p-2.5">Item</th><th className="p-2.5">Batch</th><th className="p-2.5 text-right">Qty</th><th className="p-2.5">Expiry</th>
            </tr></thead>
            <tbody>
              {items.map((it: any, idx: number) => (
                <tr key={idx} className="border-b last:border-0">
                  <td className="p-2.5 text-xs text-muted-foreground">{idx + 1}</td>
                  <td className="p-2.5 font-medium">{it.itemName || `Item #${it.itemId}`}</td>
                  <td className="p-2.5 text-xs font-mono">{it.batchNo || "--"}</td>
                  <td className="p-2.5 text-right">{it.qty}</td>
                  <td className="p-2.5 text-xs">{it.expiryDate ? new Date(it.expiryDate).toLocaleDateString() : "--"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (view === "issue") {
    const ISSUE_TYPES = [{ value: "department", label: "Department" }, { value: "patient", label: "Patient" }, { value: "counter_sale", label: "Counter Sale" }];
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Issue Stock (FEFO/FIFO)</h3>
          <Button variant="outline" size="sm" onClick={() => setView("issue-list")}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
        </div>
        <div className="bg-blue-50 border border-blue-200 rounded-lg p-3 text-xs text-blue-800">
          Items are issued using FEFO (First Expiry, First Out) by default. Enable manual override to select a specific batch.
        </div>
        <div className="grid grid-cols-3 gap-4">
          <div>
            <Label className="text-xs">Issue Type *</Label>
            <Select value={issueForm.issueType} onValueChange={v => setIssueForm({ ...issueForm, issueType: v as any, departmentId: "", patientId: "", patientName: "" })}>
              <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
              <SelectContent>{ISSUE_TYPES.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          {issueForm.issueType === "department" && (
            <div>
              <Label className="text-xs">Department *</Label>
              <Select value={issueForm.departmentId} onValueChange={v => setIssueForm({ ...issueForm, departmentId: v })}>
                <SelectTrigger className="mt-1"><SelectValue placeholder="Select department" /></SelectTrigger>
                <SelectContent>{departments.map((d: any) => <SelectItem key={d.id} value={String(d.id)}>{d.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          )}
          {issueForm.issueType === "patient" && (
            <div className="relative">
              <Label className="text-xs">Patient *</Label>
              {issueForm.patientId ? (
                <div className="mt-1 flex items-center gap-2 border rounded-md px-3 py-2 text-sm bg-muted/30">
                  <span className="flex-1">{issueForm.patientName}</span>
                  <Button variant="ghost" size="sm" className="h-5 w-5 p-0" onClick={() => setIssueForm({ ...issueForm, patientId: "", patientName: "" })}><X className="h-3 w-3" /></Button>
                </div>
              ) : (
                <>
                  <Input value={patientSearch} onChange={e => searchPatients(e.target.value)} placeholder="Search by name or MRN..." className="mt-1" />
                  {patientResults.length > 0 && (
                    <div className="absolute z-10 w-full mt-1 bg-white border rounded-lg shadow-lg max-h-48 overflow-y-auto">
                      {patientResults.map((p: any) => (
                        <div key={p.id} className="flex items-center justify-between px-3 py-2 text-xs hover:bg-muted/30 cursor-pointer border-b last:border-0" onClick={() => { setIssueForm({ ...issueForm, patientId: String(p.id), patientName: p.fullName }); setPatientResults([]); setPatientSearch(""); }}>
                          <span className="font-mono text-muted-foreground mr-2">{p.mrn}</span>
                          <span className="flex-1">{p.fullName}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          )}
          {issueForm.issueType === "counter_sale" && (
            <div>
              <Label className="text-xs">Sale/Receipt ID</Label>
              <Input value={issueForm.saleId} onChange={e => setIssueForm({ ...issueForm, saleId: e.target.value })} className="mt-1" placeholder="Optional" />
            </div>
          )}
          <div>
            <Label className="text-xs">Issued By *</Label>
            <Input value={issueForm.issuedBy} onChange={e => setIssueForm({ ...issueForm, issuedBy: e.target.value })} className="mt-1" />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <Label className="text-xs">Issue Date *</Label>
            <Input type="date" value={issueForm.issueDate} onChange={e => setIssueForm({ ...issueForm, issueDate: e.target.value })} className="mt-1" />
          </div>
          <div>
            <Label className="text-xs">Remarks</Label>
            <Input value={issueForm.remarks} onChange={e => setIssueForm({ ...issueForm, remarks: e.target.value })} className="mt-1" placeholder="Optional" />
          </div>
        </div>
        <div className="border rounded-lg p-3">
          <div className="flex items-center gap-3 mb-1">
            <input type="checkbox" id="manual-override" checked={issueForm.manualOverride} onChange={e => setIssueForm({ ...issueForm, manualOverride: e.target.checked, overrideReason: "" })} className="rounded" />
            <Label htmlFor="manual-override" className="text-xs cursor-pointer">Manual Batch Override (bypass FEFO)</Label>
          </div>
          {issueForm.manualOverride && (
            <div className="mt-2">
              <Label className="text-xs">Override Reason *</Label>
              <Input value={issueForm.overrideReason} onChange={e => setIssueForm({ ...issueForm, overrideReason: e.target.value })} className="mt-1" placeholder="Reason for overriding FEFO selection" />
            </div>
          )}
        </div>
        <div className="border-t pt-4">
          <h4 className="text-sm font-semibold mb-3">Items to Issue</h4>
          <div className="relative mb-3">
            <div className="flex gap-2 items-center">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                <Input value={issueSearch} onChange={e => setIssueSearch(e.target.value)} placeholder="Search items or scan barcode..." className="pl-9 h-9 text-sm" />
              </div>
              <BarcodeScanner onScan={(code) => {
                const match = allItems.find((it: any) => it.barcode === code || it.itemCode === code);
                if (match) { setIssueItems([...issueItems, { itemId: match.id, itemName: match.name, qty: 1, batchNo: "" }]); }
                else { setIssueSearch(code); }
              }} buttonSize="sm" buttonVariant="outline" label="Scan" />
            </div>
            {issueSearch && filteredIssueItems.length > 0 && (
              <div className="absolute z-10 w-full mt-1 bg-white border rounded-lg shadow-lg max-h-48 overflow-y-auto">
                {filteredIssueItems.map((it: any) => (
                  <div key={it.id} className="flex items-center justify-between px-3 py-2 text-xs hover:bg-muted/30 cursor-pointer border-b last:border-0" onClick={() => { setIssueItems([...issueItems, { itemId: it.id, itemName: it.name, qty: 1, batchNo: "" }]); setIssueSearch(""); }}>
                    <span className="font-mono text-muted-foreground mr-2">{it.itemCode}</span>
                    <span className="flex-1">{it.name}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
          {issueItems.length > 0 && (
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-sm">
                <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                  <th className="p-2.5">Item</th>
                  {issueForm.manualOverride && <th className="p-2.5">Batch No.</th>}
                  <th className="p-2.5 text-right">Issue Qty</th><th className="p-2.5 w-8"></th>
                </tr></thead>
                <tbody>
                  {issueItems.map((it, idx) => (
                    <tr key={idx} className="border-b last:border-0">
                      <td className="p-2.5 font-medium">{it.itemName}</td>
                      {issueForm.manualOverride && (
                        <td className="p-2.5">
                          <Input value={it.batchNo} onChange={e => { const items = [...issueItems]; items[idx].batchNo = e.target.value; setIssueItems(items); }} className="w-32 h-7 text-xs" placeholder="Batch #" />
                        </td>
                      )}
                      <td className="p-2.5 text-right">
                        <Input type="number" value={it.qty} min={1} onChange={e => { const items = [...issueItems]; items[idx].qty = Math.max(1, parseInt(e.target.value) || 1); setIssueItems(items); }} className="w-20 h-7 text-xs text-right ml-auto" />
                      </td>
                      <td className="p-2.5"><Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={() => setIssueItems(issueItems.filter((_, i) => i !== idx))}><X className="h-3 w-3" /></Button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <div className="flex justify-end gap-2 pt-2 border-t">
          <Button variant="outline" onClick={() => setView("issue-list")}>Cancel</Button>
          <Button onClick={() => {
            if (!issueForm.issuedBy || issueItems.length === 0) return;
            if (issueForm.issueType === "department" && !issueForm.departmentId) return;
            if (issueForm.issueType === "patient" && !issueForm.patientId) return;
            if (issueForm.manualOverride && !issueForm.overrideReason) return;
            issueMutation.mutate({
              issueType: issueForm.issueType,
              departmentId: issueForm.departmentId ? parseInt(issueForm.departmentId) : undefined,
              patientId: issueForm.patientId ? parseInt(issueForm.patientId) : undefined,
              saleId: issueForm.saleId || undefined,
              branchId: branchFilter ? parseInt(branchFilter) : undefined,
              issuedBy: issueForm.issuedBy,
              issueDate: issueForm.issueDate,
              remarks: issueForm.remarks || undefined,
              manualOverride: issueForm.manualOverride || undefined,
              overrideReason: issueForm.manualOverride ? issueForm.overrideReason : undefined,
              items: issueItems.map(it => ({ itemId: it.itemId, qty: it.qty, ...(issueForm.manualOverride && it.batchNo ? { batchNo: it.batchNo } : {}) })),
            });
          }} disabled={!issueForm.issuedBy || issueItems.length === 0 || issueMutation.isPending}>
            {issueMutation.isPending ? "Issuing..." : "Issue Stock (FEFO)"}
          </Button>
        </div>
      </div>
    );
  }

  if (view === "return-list") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-base font-semibold">Department Returns</h3>
            <span className="text-xs text-muted-foreground">({deptReturns.length} records)</span>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => setView("balance")}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
            <Button size="sm" className="h-8 text-xs" onClick={() => { setReturnForm({ departmentId: "", returnedBy: "", receivedBy: "", returnDate: new Date().toISOString().split("T")[0], remarks: "", issueNoteId: "" }); setReturnItems([]); setView("return-create"); }}><Plus className="h-3.5 w-3.5 mr-1" />New Return</Button>
          </div>
        </div>
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
              <th className="p-2.5">Return #</th><th className="p-2.5">Date</th><th className="p-2.5">Department</th><th className="p-2.5">Against Issue</th><th className="p-2.5">Branch</th><th className="p-2.5 text-right">Items</th><th className="p-2.5">Status</th>
            </tr></thead>
            <tbody>
              {deptReturns.length === 0 ? <tr><td colSpan={7} className="p-6 text-center text-muted-foreground text-sm">No returns found</td></tr> :
                deptReturns.map((ret: any) => (
                  <tr key={ret.id} className="border-b last:border-0 hover:bg-muted/20 cursor-pointer" onClick={() => { setReturnDetailView(ret); setView("return-detail"); }}>
                    <td className="p-2.5 font-mono text-xs font-medium">{ret.returnNumber}</td>
                    <td className="p-2.5 text-xs">{ret.returnDate ? new Date(ret.returnDate).toLocaleDateString() : "--"}</td>
                    <td className="p-2.5 text-xs">{ret.departmentName || "--"}</td>
                    <td className="p-2.5 text-xs font-mono">{ret.issueNumber || "--"}</td>
                    <td className="p-2.5 text-xs">{ret.branchName || "--"}</td>
                    <td className="p-2.5 text-right text-xs">{(ret.items || []).length}</td>
                    <td className="p-2.5"><span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${ret.status === "approved" ? "bg-green-100 text-green-800" : ret.status === "rejected" ? "bg-red-100 text-red-800" : "bg-yellow-100 text-yellow-800"}`}>{ret.status}</span></td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (view === "return-detail" && returnDetailView) {
    const ret = returnDetailView;
    const items = (ret.items || []) as any[];
    const goodItems = items.filter((it: any) => it.condition === "good");
    const damagedItems = items.filter((it: any) => it.condition !== "good");
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Return: {ret.returnNumber}</h3>
          <Button variant="outline" size="sm" onClick={() => setView("return-list")}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 bg-muted/30 rounded-lg p-4 text-xs">
          <div><span className="text-muted-foreground">Date</span><p className="font-medium mt-0.5">{ret.returnDate ? new Date(ret.returnDate).toLocaleDateString() : "--"}</p></div>
          <div><span className="text-muted-foreground">Department</span><p className="font-medium mt-0.5">{ret.departmentName || "--"}</p></div>
          <div><span className="text-muted-foreground">Against Issue</span><p className="font-medium mt-0.5 font-mono">{ret.issueNumber || "Standalone"}</p></div>
          <div><span className="text-muted-foreground">Branch</span><p className="font-medium mt-0.5">{ret.branchName || "--"}</p></div>
          <div><span className="text-muted-foreground">Returned By</span><p className="font-medium mt-0.5">{ret.returnedBy}</p></div>
          <div><span className="text-muted-foreground">Received By</span><p className="font-medium mt-0.5">{ret.receivedBy || "--"}</p></div>
          <div><span className="text-muted-foreground">Status</span><p className="font-medium mt-0.5"><span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${ret.status === "approved" ? "bg-green-100 text-green-800" : ret.status === "rejected" ? "bg-red-100 text-red-800" : "bg-yellow-100 text-yellow-800"}`}>{ret.status}</span></p></div>
          {ret.approvedBy && <div><span className="text-muted-foreground">Approved By</span><p className="font-medium mt-0.5">{ret.approvedBy}</p></div>}
        </div>
        {ret.remarks && <div className="bg-muted/20 rounded-lg p-3 text-xs"><span className="text-muted-foreground">Remarks:</span> {ret.remarks}</div>}
        {damagedItems.length > 0 && (
          <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-800">
            {damagedItems.length} item(s) returned as damaged/expired -- these will not be credited back to stock.
          </div>
        )}
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
              <th className="p-2.5">#</th><th className="p-2.5">Item</th><th className="p-2.5">Batch</th><th className="p-2.5 text-right">Issued</th><th className="p-2.5 text-right">Returned</th><th className="p-2.5">Condition</th>
            </tr></thead>
            <tbody>
              {items.map((it: any, idx: number) => (
                <tr key={idx} className="border-b last:border-0">
                  <td className="p-2.5 text-xs text-muted-foreground">{idx + 1}</td>
                  <td className="p-2.5 font-medium">{it.itemName || `Item #${it.itemId}`}</td>
                  <td className="p-2.5 text-xs font-mono">{it.batchNo || "--"}</td>
                  <td className="p-2.5 text-right text-xs">{it.issuedQty || "--"}</td>
                  <td className="p-2.5 text-right font-medium">{it.returnQty}</td>
                  <td className="p-2.5"><span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${it.condition === "good" ? "bg-green-100 text-green-800" : it.condition === "damaged" ? "bg-red-100 text-red-800" : "bg-amber-100 text-amber-800"}`}>{it.condition}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {ret.status === "pending" && (
          <div className="flex justify-end gap-2 pt-2 border-t">
            <Button variant="outline" className="text-red-600 border-red-200 hover:bg-red-50" onClick={() => {
              const reason = prompt("Rejection reason (optional):");
              returnRejectMutation.mutate({ id: ret.id, approvedBy: "admin", remarks: reason || undefined });
            }} disabled={returnRejectMutation.isPending}><XCircle className="h-3.5 w-3.5 mr-1" />Reject</Button>
            <Button onClick={() => {
              const receivedBy = prompt("Received by (store keeper name):");
              if (!receivedBy) return;
              returnApproveMutation.mutate({ id: ret.id, approvedBy: "admin", receivedBy });
            }} disabled={returnApproveMutation.isPending}><CheckCircle className="h-3.5 w-3.5 mr-1" />{returnApproveMutation.isPending ? "Approving..." : "Approve & Credit Stock"}</Button>
          </div>
        )}
      </div>
    );
  }

  if (view === "return-create") {
    const deptIssues = issues.filter((iss: any) => iss.issueType === "department" && iss.departmentId);
    const filteredDeptIssues = returnIssueSearch ? deptIssues.filter((iss: any) =>
      iss.issueNumber?.toLowerCase().includes(returnIssueSearch.toLowerCase()) ||
      iss.departmentName?.toLowerCase().includes(returnIssueSearch.toLowerCase())
    ).slice(0, 8) : [];
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Return Stock to Store</h3>
          <Button variant="outline" size="sm" onClick={() => setView("return-list")}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
        </div>
        <div className="bg-blue-50 border border-blue-200 rounded-lg p-3 text-xs text-blue-800">
          Return unused items from a department back to the store. You can link to an existing issue note for partial return tracking, or create a standalone return. Only items in "good" condition are credited back to stock.
        </div>
        <div className="grid grid-cols-3 gap-4">
          <div className="relative">
            <Label className="text-xs">Against Issue Note (optional)</Label>
            {returnForm.issueNoteId ? (
              <div className="mt-1 flex items-center gap-2 border rounded-md px-3 py-2 text-sm bg-muted/30">
                <span className="flex-1 font-mono text-xs">{deptIssues.find((i: any) => String(i.id) === returnForm.issueNoteId)?.issueNumber || returnForm.issueNoteId}</span>
                <Button variant="ghost" size="sm" className="h-5 w-5 p-0" onClick={() => { setReturnForm({ ...returnForm, issueNoteId: "", departmentId: "" }); setReturnItems([]); }}><X className="h-3 w-3" /></Button>
              </div>
            ) : (
              <>
                <Input value={returnIssueSearch} onChange={e => setReturnIssueSearch(e.target.value)} placeholder="Search by issue # or dept..." className="mt-1" />
                {filteredDeptIssues.length > 0 && (
                  <div className="absolute z-10 w-full mt-1 bg-white border rounded-lg shadow-lg max-h-48 overflow-y-auto">
                    {filteredDeptIssues.map((iss: any) => (
                      <div key={iss.id} className="flex items-center justify-between px-3 py-2 text-xs hover:bg-muted/30 cursor-pointer border-b last:border-0" onClick={() => {
                        setReturnForm({ ...returnForm, issueNoteId: String(iss.id), departmentId: String(iss.departmentId || "") });
                        setReturnIssueSearch("");
                        loadReturnableItems(String(iss.id));
                      }}>
                        <span className="font-mono text-muted-foreground mr-2">{iss.issueNumber}</span>
                        <span className="flex-1">{iss.departmentName || "--"}</span>
                        <span className="text-muted-foreground ml-2">{iss.issueDate ? new Date(iss.issueDate).toLocaleDateString() : ""}</span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
          <div>
            <Label className="text-xs">Department *</Label>
            <Select value={returnForm.departmentId} onValueChange={v => setReturnForm({ ...returnForm, departmentId: v })}>
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select department" /></SelectTrigger>
              <SelectContent>{departments.map((d: any) => <SelectItem key={d.id} value={String(d.id)}>{d.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Return Date *</Label>
            <Input type="date" value={returnForm.returnDate} onChange={e => setReturnForm({ ...returnForm, returnDate: e.target.value })} className="mt-1" />
          </div>
        </div>
        <div className="grid grid-cols-3 gap-4">
          <div>
            <Label className="text-xs">Returned By *</Label>
            <Input value={returnForm.returnedBy} onChange={e => setReturnForm({ ...returnForm, returnedBy: e.target.value })} className="mt-1" placeholder="Ward nurse / dept staff" />
          </div>
          <div>
            <Label className="text-xs">Received By</Label>
            <Input value={returnForm.receivedBy} onChange={e => setReturnForm({ ...returnForm, receivedBy: e.target.value })} className="mt-1" placeholder="Store keeper (optional)" />
          </div>
          <div>
            <Label className="text-xs">Remarks</Label>
            <Input value={returnForm.remarks} onChange={e => setReturnForm({ ...returnForm, remarks: e.target.value })} className="mt-1" placeholder="Optional" />
          </div>
        </div>
        <div className="border-t pt-4">
          <h4 className="text-sm font-semibold mb-3">Items to Return</h4>
          {!returnForm.issueNoteId && (
            <div className="relative mb-3">
              <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
              <Input value={returnItemSearch} onChange={e => setReturnItemSearch(e.target.value)} placeholder="Search items to add manually..." className="pl-9 h-9 text-sm" />
              {returnItemSearch && (allItems || []).filter((it: any) =>
                (it.name?.toLowerCase().includes(returnItemSearch.toLowerCase()) || it.itemCode?.toLowerCase().includes(returnItemSearch.toLowerCase())) &&
                !returnItems.find(ri => ri.itemId === it.id)
              ).slice(0, 8).length > 0 && (
                <div className="absolute z-10 w-full mt-1 bg-white border rounded-lg shadow-lg max-h-48 overflow-y-auto">
                  {(allItems || []).filter((it: any) =>
                    (it.name?.toLowerCase().includes(returnItemSearch.toLowerCase()) || it.itemCode?.toLowerCase().includes(returnItemSearch.toLowerCase())) &&
                    !returnItems.find(ri => ri.itemId === it.id)
                  ).slice(0, 8).map((it: any) => (
                    <div key={it.id} className="flex items-center justify-between px-3 py-2 text-xs hover:bg-muted/30 cursor-pointer border-b last:border-0" onClick={() => {
                      setReturnItems([...returnItems, { itemId: it.id, itemName: it.name, issuedQty: 0, returnQty: 1, batchNo: "", expiryDate: "", unitCost: "0", condition: "good" }]);
                      setReturnItemSearch("");
                    }}>
                      <span className="font-mono text-muted-foreground mr-2">{it.itemCode}</span>
                      <span className="flex-1">{it.name}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
          {returnItems.length > 0 ? (
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-sm">
                <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                  <th className="p-2.5">Item</th><th className="p-2.5">Batch</th>
                  {returnForm.issueNoteId && <th className="p-2.5 text-right">Issued</th>}
                  <th className="p-2.5 text-right">Return Qty</th><th className="p-2.5">Condition</th><th className="p-2.5 w-8"></th>
                </tr></thead>
                <tbody>
                  {returnItems.map((it, idx) => (
                    <tr key={idx} className="border-b last:border-0">
                      <td className="p-2.5 font-medium text-xs">{it.itemName}</td>
                      <td className="p-2.5 text-xs font-mono">{it.batchNo || "--"}</td>
                      {returnForm.issueNoteId && <td className="p-2.5 text-right text-xs">{it.issuedQty}</td>}
                      <td className="p-2.5 text-right">
                        <Input type="number" value={it.returnQty} min={1} max={it.issuedQty || undefined} onChange={e => { const items = [...returnItems]; items[idx].returnQty = Math.max(1, parseInt(e.target.value) || 1); setReturnItems(items); }} className="w-20 h-7 text-xs text-right ml-auto" />
                      </td>
                      <td className="p-2.5">
                        <Select value={it.condition} onValueChange={v => { const items = [...returnItems]; items[idx].condition = v; setReturnItems(items); }}>
                          <SelectTrigger className="h-7 text-xs w-28"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="good">Good</SelectItem>
                            <SelectItem value="damaged">Damaged</SelectItem>
                            <SelectItem value="expired">Expired</SelectItem>
                          </SelectContent>
                        </Select>
                      </td>
                      <td className="p-2.5"><Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={() => setReturnItems(returnItems.filter((_, i) => i !== idx))}><X className="h-3 w-3" /></Button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="text-center text-sm text-muted-foreground py-6 border rounded-lg">
              {returnForm.issueNoteId ? "No returnable items found for this issue note" : "Search and add items to return"}
            </div>
          )}
        </div>
        <div className="flex justify-end gap-2 pt-2 border-t">
          <Button variant="outline" onClick={() => setView("return-list")}>Cancel</Button>
          <Button onClick={() => {
            if (!returnForm.departmentId || !returnForm.returnedBy || returnItems.length === 0) return;
            returnMutation.mutate({
              departmentId: parseInt(returnForm.departmentId),
              branchId: branchFilter ? parseInt(branchFilter) : undefined,
              issueNoteId: returnForm.issueNoteId ? parseInt(returnForm.issueNoteId) : undefined,
              returnDate: returnForm.returnDate,
              returnedBy: returnForm.returnedBy,
              receivedBy: returnForm.receivedBy || undefined,
              remarks: returnForm.remarks || undefined,
              items: returnItems.map(it => ({
                itemId: it.itemId, returnQty: it.returnQty, issuedQty: it.issuedQty,
                batchNo: it.batchNo || undefined, expiryDate: it.expiryDate || undefined,
                unitCost: it.unitCost || undefined, condition: it.condition,
              })),
            });
          }} disabled={!returnForm.departmentId || !returnForm.returnedBy || returnItems.length === 0 || returnMutation.isPending}>
            {returnMutation.isPending ? "Submitting..." : "Submit Return"}
          </Button>
        </div>
      </div>
    );
  }

  if (view === "adjust-list") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-base font-semibold">Adjustment History</h3>
            <span className="text-xs text-muted-foreground">({adjustments.length} records)</span>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => setView("balance")}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
            <Button size="sm" className="h-8 text-xs" onClick={() => setView("adjust")}><Plus className="h-3.5 w-3.5 mr-1" />New Adjustment</Button>
          </div>
        </div>

        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
              <th className="p-3">Adj #</th><th className="p-3">Item</th><th className="p-3">Type</th>
              <th className="p-3 text-right">Qty</th><th className="p-3">Reason</th><th className="p-3">Adjusted By</th>
              <th className="p-3">Authorized By</th><th className="p-3">Status</th><th className="p-3">Actions</th>
            </tr></thead>
            <tbody>
              {adjustments.length === 0 && <tr><td colSpan={9} className="p-8 text-center text-muted-foreground">No adjustments recorded yet</td></tr>}
              {adjustments.map((a: any) => (
                <tr key={a.id} className="border-b last:border-0 hover:bg-muted/30 cursor-pointer" onClick={() => { setAdjDetailView(a); setView("adjust-detail"); }}>
                  <td className="p-3 font-mono text-xs">{a.adjustmentNumber}</td>
                  <td className="p-3 text-xs">{a.itemName}</td>
                  <td className="p-3">
                    <span className={`text-xs px-1.5 py-0.5 rounded ${a.adjustmentType === "positive" ? "bg-green-100 text-green-700" : "bg-red-100 text-red-700"}`}>
                      {a.adjustmentType === "positive" ? "Positive" : "Negative"}
                    </span>
                  </td>
                  <td className="p-3 text-right font-mono font-medium">{a.adjustmentType === "positive" ? "+" : "-"}{a.adjustmentQty}</td>
                  <td className="p-3 text-xs">{a.reasonCode.replace(/_/g, " ").replace(/\b\w/g, (c: string) => c.toUpperCase())}</td>
                  <td className="p-3 text-xs">{a.adjustedBy}</td>
                  <td className="p-3 text-xs">{a.authorizedBy}</td>
                  <td className="p-3"><StatusBadge status={a.status} /></td>
                  <td className="p-3" onClick={e => e.stopPropagation()}>
                    <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => { setAdjDetailView(a); setView("adjust-detail"); }}><Eye className="h-3 w-3" /></Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (view === "adjust-detail" && adjDetailView) {
    const a = adjDetailView;
    const reasonLabel = a.reasonCode.replace(/_/g, " ").replace(/\b\w/g, (c: string) => c.toUpperCase());
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Adjustment: {a.adjustmentNumber}</h3>
          <Button variant="outline" size="sm" onClick={() => { setView("adjust-list"); setAdjDetailView(null); }}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
        </div>

        <div className="grid grid-cols-4 gap-4 bg-muted/30 rounded-lg p-4 text-sm">
          <div><span className="text-xs text-muted-foreground block">Item</span><span className="font-medium">{a.itemName}</span></div>
          <div><span className="text-xs text-muted-foreground block">Item Code</span><span className="font-mono text-xs">{a.itemCode}</span></div>
          <div><span className="text-xs text-muted-foreground block">Type</span>
            <span className={`text-xs px-1.5 py-0.5 rounded ${a.adjustmentType === "positive" ? "bg-green-100 text-green-700" : "bg-red-100 text-red-700"}`}>
              {a.adjustmentType === "positive" ? "Positive (+)" : "Negative (-)"}
            </span>
          </div>
          <div><span className="text-xs text-muted-foreground block">Status</span><StatusBadge status={a.status} /></div>

          <div><span className="text-xs text-muted-foreground block">Adjustment Qty</span>
            <span className={`font-semibold ${a.adjustmentType === "positive" ? "text-green-600" : "text-red-600"}`}>{a.adjustmentType === "positive" ? "+" : "-"}{a.adjustmentQty}</span>
          </div>
          <div><span className="text-xs text-muted-foreground block">Opening Qty</span>{a.openingQty}</div>
          <div><span className="text-xs text-muted-foreground block">Closing Qty</span><span className="font-medium">{a.closingQty}</span></div>
          <div><span className="text-xs text-muted-foreground block">Batch</span>{a.batchNo || "-"}</div>

          <div><span className="text-xs text-muted-foreground block">Reason Code</span><span className="font-medium">{reasonLabel}</span></div>
          {a.reasonDetail && <div className="col-span-3"><span className="text-xs text-muted-foreground block">Reason Details</span>{a.reasonDetail}</div>}
          <div><span className="text-xs text-muted-foreground block">Branch</span>{a.branchName || "All / Unassigned"}</div>
          <div><span className="text-xs text-muted-foreground block">Date</span>{a.adjustmentDate}</div>
          <div><span className="text-xs text-muted-foreground block">Adjusted By</span>{a.adjustedBy}</div>
          <div><span className="text-xs text-muted-foreground block">Authorized By</span><span className="font-medium">{a.authorizedBy}</span></div>

          {a.approvedBy && <div><span className="text-xs text-muted-foreground block">{a.status === "rejected" ? "Rejected By" : "Approved By"}</span>{a.approvedBy}</div>}
          {a.approvedAt && <div><span className="text-xs text-muted-foreground block">{a.status === "rejected" ? "Rejected At" : "Approved At"}</span>{new Date(a.approvedAt).toLocaleString()}</div>}
          {a.rejectionReason && <div className="col-span-4"><span className="text-xs text-muted-foreground block">Rejection Reason</span><span className="text-red-600">{a.rejectionReason}</span></div>}
        </div>

        {a.status === "pending" && (
          <div className="flex justify-end gap-2 border-t pt-4">
            <Button variant="outline" className="text-red-600 border-red-200" onClick={() => {
              const reason = prompt("Rejection reason:");
              if (reason) adjActionMutation.mutate({ id: a.id, action: "reject", payload: { rejectedBy: "Admin", reason } });
            }} disabled={adjActionMutation.isPending}><XCircle className="h-3.5 w-3.5 mr-1" />Reject</Button>
            <Button onClick={() => adjActionMutation.mutate({ id: a.id, action: "approve", payload: { approvedBy: "Admin" } })} disabled={adjActionMutation.isPending}>
              <CheckCircle className="h-3.5 w-3.5 mr-1" />{adjActionMutation.isPending ? "Processing..." : "Approve & Apply"}
            </Button>
          </div>
        )}

        {a.status === "approved" && (
          <div className="bg-green-50 border border-green-200 rounded-lg p-3 text-xs text-green-800">
            This adjustment has been approved and applied to the stock ledger. Opening: {a.openingQty}, Closing: {a.closingQty}.
          </div>
        )}
      </div>
    );
  }

  if (view === "adjust") {
    const activeReasons = adjustForm.adjustmentType === "positive" ? POSITIVE_REASONS : NEGATIVE_REASONS;
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Create Stock Adjustment</h3>
          <Button variant="outline" size="sm" onClick={() => { setView("adjust-list"); resetAdjustForm(); }}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
        </div>

        <div className="flex gap-2 mb-2">
          <button className={`px-3 py-1.5 text-xs font-medium rounded border ${adjustForm.adjustmentType === "positive" ? "bg-green-600 text-white border-green-600" : "hover:bg-muted border-border"}`}
            onClick={() => setAdjustForm({ ...adjustForm, adjustmentType: "positive", reasonCode: "" })}>Positive Adjustment (+)</button>
          <button className={`px-3 py-1.5 text-xs font-medium rounded border ${adjustForm.adjustmentType === "negative" ? "bg-red-600 text-white border-red-600" : "hover:bg-muted border-border"}`}
            onClick={() => setAdjustForm({ ...adjustForm, adjustmentType: "negative", reasonCode: "" })}>Negative Adjustment (-)</button>
        </div>

        {adjustForm.adjustmentType === "positive" ? (
          <div className="bg-green-50 border border-green-200 rounded-lg p-3 text-xs text-green-800">
            Positive adjustments add stock: found stock, customer/patient returns, count corrections (upward). Requires authorization and approval before stock is updated.
          </div>
        ) : (
          <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-800">
            Negative adjustments reduce stock: breakage, damage, expiry write-off, theft/loss. Requires authorization and approval before stock is updated.
          </div>
        )}

        <div className="grid grid-cols-2 gap-4">
          <div>
            <Label className="text-xs">Item *</Label>
            <Select value={adjustForm.itemId} onValueChange={v => setAdjustForm({ ...adjustForm, itemId: v })}>
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select item" /></SelectTrigger>
              <SelectContent>{allItems.map((it: any) => <SelectItem key={it.id} value={String(it.id)}>{it.itemCode} - {it.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Batch No (optional)</Label>
            <Input value={adjustForm.batchNo} onChange={e => setAdjustForm({ ...adjustForm, batchNo: e.target.value })} className="mt-1" placeholder="Leave blank for unbatched" />
          </div>
          <div>
            <Label className="text-xs">Quantity * (always positive)</Label>
            <Input type="number" min={1} value={adjustForm.adjustmentQty} onChange={e => setAdjustForm({ ...adjustForm, adjustmentQty: e.target.value })} className="mt-1" placeholder="Enter quantity" />
          </div>
          <div>
            <Label className="text-xs">Reason Code *</Label>
            <Select value={adjustForm.reasonCode} onValueChange={v => setAdjustForm({ ...adjustForm, reasonCode: v })}>
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select reason" /></SelectTrigger>
              <SelectContent>{activeReasons.map(r => <SelectItem key={r.code} value={r.code}>{r.label}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="col-span-2">
            <Label className="text-xs">Reason Detail (optional)</Label>
            <Textarea value={adjustForm.reasonDetail} onChange={e => setAdjustForm({ ...adjustForm, reasonDetail: e.target.value })} className="mt-1" rows={2} placeholder="Additional details about this adjustment" />
          </div>
          <div>
            <Label className="text-xs">Adjusted By *</Label>
            <Input value={adjustForm.adjustedBy} onChange={e => setAdjustForm({ ...adjustForm, adjustedBy: e.target.value })} className="mt-1" placeholder="Person making the adjustment" />
          </div>
          <div>
            <Label className="text-xs">Authorized By * (supervisor/manager)</Label>
            <Input value={adjustForm.authorizedBy} onChange={e => setAdjustForm({ ...adjustForm, authorizedBy: e.target.value })} className="mt-1" placeholder="Authorizing supervisor" />
          </div>
          <div>
            <Label className="text-xs">Date *</Label>
            <Input type="date" value={adjustForm.adjustmentDate} onChange={e => setAdjustForm({ ...adjustForm, adjustmentDate: e.target.value })} className="mt-1" />
          </div>
        </div>

        <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-800">
          Adjustments require approval before stock is updated. After submission, the adjustment will appear as "Pending" and must be approved to take effect.
        </div>

        <div className="flex justify-end gap-2 pt-2 border-t">
          <Button variant="outline" onClick={() => { setView("adjust-list"); resetAdjustForm(); }}>Cancel</Button>
          <Button onClick={() => {
            if (!adjustForm.itemId || !adjustForm.adjustmentQty || !adjustForm.reasonCode || !adjustForm.adjustedBy || !adjustForm.authorizedBy) return;
            adjustMutation.mutate({
              itemId: parseInt(adjustForm.itemId),
              branchId: branchFilter ? parseInt(branchFilter) : undefined,
              batchNo: adjustForm.batchNo || undefined,
              adjustmentType: adjustForm.adjustmentType,
              adjustmentQty: parseInt(adjustForm.adjustmentQty),
              reasonCode: adjustForm.reasonCode,
              reasonDetail: adjustForm.reasonDetail || undefined,
              adjustedBy: adjustForm.adjustedBy,
              authorizedBy: adjustForm.authorizedBy,
              adjustmentDate: adjustForm.adjustmentDate,
            });
          }} disabled={!adjustForm.itemId || !adjustForm.adjustmentQty || !adjustForm.reasonCode || !adjustForm.adjustedBy || !adjustForm.authorizedBy || adjustMutation.isPending}>
            {adjustMutation.isPending ? "Submitting..." : "Submit for Approval"}
          </Button>
        </div>
      </div>
    );
  }

  if (view === "item-detail" && itemDetail) {
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Item Stock Detail: {itemDetail.item?.name}</h3>
          <Button variant="outline" size="sm" onClick={() => { setView("balance"); setSelectedItemId(null); }}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
        </div>
        <div className="grid grid-cols-4 gap-4">
          <div className="bg-muted/30 rounded-lg p-4">
            <div className="text-xs text-muted-foreground">Total Quantity</div>
            <div className="text-xl font-bold mt-1">{itemDetail.totalQty}</div>
          </div>
          <div className="bg-muted/30 rounded-lg p-4">
            <div className="text-xs text-muted-foreground">WAC (Weighted Avg Cost)</div>
            <div className="text-xl font-bold mt-1">Rs {parseFloat(itemDetail.wac || "0").toFixed(2)}</div>
          </div>
          <div className="bg-muted/30 rounded-lg p-4">
            <div className="text-xs text-muted-foreground">Total Stock Value</div>
            <div className="text-xl font-bold mt-1">Rs {parseFloat(itemDetail.totalValue || "0").toLocaleString()}</div>
          </div>
          <div className="bg-muted/30 rounded-lg p-4">
            <div className="text-xs text-muted-foreground">Active Batches</div>
            <div className="text-xl font-bold mt-1">{itemDetail.batches?.length || 0}</div>
          </div>
        </div>
        <div>
          <h4 className="text-sm font-semibold mb-2">Batches / Stock Breakdown</h4>
          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                <th className="p-2.5">Batch</th><th className="p-2.5">Branch</th><th className="p-2.5">Expiry</th>
                <th className="p-2.5 text-right">Qty</th><th className="p-2.5 text-right">Unit Cost</th>
                <th className="p-2.5 text-right">Value</th><th className="p-2.5">Status</th>
              </tr></thead>
              <tbody>
                {(itemDetail.batches || []).map((b: any) => {
                  const today = new Date(); today.setHours(0,0,0,0);
                  const expiryMs = b.expiryDate ? new Date(b.expiryDate + "T00:00:00").getTime() : null;
                  const daysToExpiry = expiryMs ? Math.ceil((expiryMs - today.getTime()) / 86400000) : null;
                  const isExpired = daysToExpiry !== null && daysToExpiry < 0;
                  const isExpiring30 = daysToExpiry !== null && daysToExpiry >= 0 && daysToExpiry <= 30;
                  const isExpiring60 = daysToExpiry !== null && daysToExpiry > 30 && daysToExpiry <= 60;
                  const isExpiring90 = daysToExpiry !== null && daysToExpiry > 60 && daysToExpiry <= 90;
                  const isShortExpiry = isExpired || isExpiring30;
                  return (
                    <tr key={b.id} className={`border-b last:border-0 ${isExpired ? "bg-red-100/70" : isExpiring30 ? "bg-red-50/60" : isExpiring60 ? "bg-orange-50/50" : isExpiring90 ? "bg-amber-50/40" : "hover:bg-muted/30"}`}>
                      <td className={`p-2.5 font-mono text-xs ${isShortExpiry ? "text-red-700" : ""}`}>{b.batchNo || "Unbatched"}</td>
                      <td className="p-2.5 text-xs">{b.branchName || "-"}</td>
                      <td className={`p-2.5 text-xs ${isExpired ? "text-red-700 font-bold" : isExpiring30 ? "text-red-600 font-semibold" : isExpiring60 ? "text-orange-600" : ""}`}>
                        {b.expiryDate || "N/A"}
                        {daysToExpiry !== null && daysToExpiry <= 90 && (
                          <span className={`ml-1 text-[10px] ${isExpired ? "text-red-700" : isExpiring30 ? "text-red-600" : isExpiring60 ? "text-orange-600" : "text-amber-600"}`}>
                            ({isExpired ? "EXPIRED" : `${daysToExpiry}d`})
                          </span>
                        )}
                      </td>
                      <td className="p-2.5 text-right font-medium">{b.currentQty}</td>
                      <td className="p-2.5 text-right">Rs {parseFloat(b.unitCost || "0").toFixed(2)}</td>
                      <td className="p-2.5 text-right">Rs {(b.currentQty * parseFloat(b.unitCost || "0")).toFixed(2)}</td>
                      <td className="p-2.5">
                        <div className="flex flex-wrap gap-1">
                          {isExpired && <span className="text-[10px] bg-red-200 text-red-800 px-1.5 py-0.5 rounded font-bold">EXPIRED</span>}
                          {isExpiring30 && <span className="text-[10px] bg-red-100 text-red-700 px-1.5 py-0.5 rounded font-semibold">Expiring Soon</span>}
                          {isExpiring60 && <span className="text-[10px] bg-orange-100 text-orange-700 px-1.5 py-0.5 rounded">60d Expiry</span>}
                          {isExpiring90 && <span className="text-[10px] bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded">90d Expiry</span>}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
        <div className="text-xs text-muted-foreground">Valuation: Weighted Average Cost (WAC) -- GST compliant</div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {summary && (
        <div className="grid grid-cols-6 gap-3">
          <div className="bg-muted/30 rounded-lg p-3">
            <div className="text-xs text-muted-foreground">Unique Items</div>
            <div className="text-lg font-bold">{summary.total_items}</div>
          </div>
          <div className="bg-muted/30 rounded-lg p-3">
            <div className="text-xs text-muted-foreground">Total Qty</div>
            <div className="text-lg font-bold">{summary.total_qty?.toLocaleString()}</div>
          </div>
          <div className="bg-muted/30 rounded-lg p-3">
            <div className="text-xs text-muted-foreground">Stock Value</div>
            <div className="text-lg font-bold">Rs {parseFloat(summary.total_value || "0").toLocaleString()}</div>
          </div>
          <div className="bg-amber-50 rounded-lg p-3">
            <div className="text-xs text-amber-600">Low Stock</div>
            <div className="text-lg font-bold text-amber-700">{summary.low_stock_items}</div>
          </div>
          <div className="bg-orange-50 rounded-lg p-3">
            <div className="text-xs text-orange-600">Expiring (90d)</div>
            <div className="text-lg font-bold text-orange-700">{summary.expiring_batches}</div>
          </div>
          <div className="bg-red-50 rounded-lg p-3">
            <div className="text-xs text-red-600">Expired</div>
            <div className="text-lg font-bold text-red-700">{summary.expired_batches}</div>
          </div>
        </div>
      )}

      <div className="flex items-center gap-3 flex-wrap">
        <div className="flex border rounded-lg overflow-hidden">
          <button className={`px-3 py-1.5 text-xs font-medium ${view === "balance" ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`} onClick={() => setView("balance")}>Current Stock</button>
          <button className={`px-3 py-1.5 text-xs font-medium ${view === "ledger" ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`} onClick={() => setView("ledger")}>Transaction Ledger</button>
        </div>
        <Select value={branchFilter || "all"} onValueChange={v => setBranchFilter(v === "all" ? "" : v)}>
          <SelectTrigger className="h-8 w-40 text-xs"><SelectValue placeholder="All Branches" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Branches</SelectItem>
            {branches.map((b: any) => <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>)}
          </SelectContent>
        </Select>
        {view === "balance" && (
          <>
            <div className="relative flex-1 max-w-sm">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input placeholder="Search stock..." value={search} onChange={e => setSearch(e.target.value)} className="pl-9 h-8 text-xs" />
            </div>
            <BarcodeScanner onScan={(code) => setSearch(code)} buttonSize="sm" buttonVariant="outline" label="Scan" buttonClassName="h-8 text-xs" />
            <label className="flex items-center gap-1.5 text-xs"><input type="checkbox" checked={lowOnly} onChange={e => setLowOnly(e.target.checked)} />Low Stock</label>
            <label className="flex items-center gap-1.5 text-xs"><input type="checkbox" checked={expiringOnly} onChange={e => setExpiringOnly(e.target.checked)} />Expiring</label>
          </>
        )}
        {view === "ledger" && (
          <>
            <Select value={ledgerTxnType} onValueChange={setLedgerTxnType}>
              <SelectTrigger className="h-8 w-32 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Types</SelectItem>
                <SelectItem value="GRN">GRN</SelectItem>
                <SelectItem value="issue">Issue</SelectItem>
                <SelectItem value="transfer">Transfer</SelectItem>
                <SelectItem value="adjustment">Adjustment</SelectItem>
                <SelectItem value="return">Return</SelectItem>
                <SelectItem value="disposal">Disposal</SelectItem>
              </SelectContent>
            </Select>
            <Input type="date" value={ledgerFrom} onChange={e => setLedgerFrom(e.target.value)} className="h-8 w-36 text-xs" placeholder="From" />
            <Input type="date" value={ledgerTo} onChange={e => setLedgerTo(e.target.value)} className="h-8 w-36 text-xs" placeholder="To" />
          </>
        )}
        <div className="ml-auto flex items-center gap-2">
          <Button size="sm" variant="outline" className="h-8 text-xs" onClick={() => setView("return-list")}>
            <Upload className="h-3.5 w-3.5 mr-1" />Returns
          </Button>
          <Button size="sm" variant="outline" className="h-8 text-xs" onClick={() => setView("adjust-list")}>
            <ArrowLeftRight className="h-3.5 w-3.5 mr-1" />Adjustments
          </Button>
          <Button size="sm" className="h-8 text-xs" onClick={() => setView("issue-list")}>
            <TrendingDown className="h-3.5 w-3.5 mr-1" />Issue Stock
          </Button>
        </div>
      </div>

      {view === "balance" ? (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
              <th className="p-3">Code</th><th className="p-3">Item</th><th className="p-3">Category</th>
              <th className="p-3">Branch</th><th className="p-3">Batch</th><th className="p-3">Expiry</th>
              <th className="p-3 text-right">Qty</th><th className="p-3 text-right">WAC</th>
              <th className="p-3 text-right">Value</th><th className="p-3">Status</th>
            </tr></thead>
            <tbody>
              {stock.map((s: any) => {
                const isLow = s.currentQty <= s.reorderLevel;
                const today = new Date(); today.setHours(0,0,0,0);
                const expiryMs = s.expiryDate ? new Date(s.expiryDate + "T00:00:00").getTime() : null;
                const daysToExpiry = expiryMs ? Math.ceil((expiryMs - today.getTime()) / 86400000) : null;
                const isExpired = daysToExpiry !== null && daysToExpiry < 0;
                const isExpiring30 = daysToExpiry !== null && daysToExpiry >= 0 && daysToExpiry <= 30;
                const isExpiring60 = daysToExpiry !== null && daysToExpiry > 30 && daysToExpiry <= 60;
                const isExpiring90 = daysToExpiry !== null && daysToExpiry > 60 && daysToExpiry <= 90;
                const isShortExpiry = isExpired || isExpiring30;
                return (
                  <tr key={s.id} className={`border-b last:border-0 cursor-pointer ${isExpired ? "bg-red-100/70" : isExpiring30 ? "bg-red-50/60" : isExpiring60 ? "bg-orange-50/50" : isExpiring90 ? "bg-amber-50/40" : isLow ? "bg-amber-50" : "hover:bg-muted/30"}`} onClick={() => openItemDetail(s.itemId)}>
                    <td className={`p-3 font-mono text-xs ${isShortExpiry ? "text-red-700" : ""}`}>{s.itemCode}</td>
                    <td className={`p-3 font-medium ${isShortExpiry ? "text-red-800" : ""}`}>{s.itemName}</td>
                    <td className="p-3 text-muted-foreground text-xs">{s.categoryName || "-"}</td>
                    <td className="p-3 text-xs">{s.branchName || "-"}</td>
                    <td className={`p-3 font-mono text-xs ${isShortExpiry ? "text-red-700" : ""}`}>{s.batchNo || "-"}</td>
                    <td className={`p-3 text-xs ${isExpired ? "text-red-700 font-bold" : isExpiring30 ? "text-red-600 font-semibold" : isExpiring60 ? "text-orange-600 font-medium" : ""}`}>
                      {s.expiryDate || "-"}
                      {daysToExpiry !== null && daysToExpiry <= 90 && (
                        <span className={`ml-1 text-[10px] ${isExpired ? "text-red-700" : isExpiring30 ? "text-red-600" : isExpiring60 ? "text-orange-600" : "text-amber-600"}`}>
                          ({isExpired ? "EXPIRED" : `${daysToExpiry}d`})
                        </span>
                      )}
                    </td>
                    <td className="p-3 text-right font-medium">{s.currentQty}</td>
                    <td className="p-3 text-right text-xs">Rs {parseFloat(s.unitCost || "0").toFixed(2)}</td>
                    <td className="p-3 text-right font-medium">Rs {(s.currentQty * parseFloat(s.unitCost || "0")).toLocaleString()}</td>
                    <td className="p-3">
                      <div className="flex flex-wrap gap-1">
                        {isExpired && <span className="text-[10px] bg-red-200 text-red-800 px-1.5 py-0.5 rounded font-bold">EXPIRED</span>}
                        {isExpiring30 && <span className="text-[10px] bg-red-100 text-red-700 px-1.5 py-0.5 rounded font-semibold">Expiring Soon</span>}
                        {isExpiring60 && <span className="text-[10px] bg-orange-100 text-orange-700 px-1.5 py-0.5 rounded">60d Expiry</span>}
                        {isExpiring90 && <span className="text-[10px] bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded">90d Expiry</span>}
                        {isLow && <span className="text-[10px] bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded">Low Stock</span>}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {stock.length === 0 && <tr><td colSpan={10} className="p-6 text-center text-muted-foreground">No stock data</td></tr>}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
              <th className="p-3">Date</th><th className="p-3">Item</th><th className="p-3">Branch</th>
              <th className="p-3">Batch</th><th className="p-3">Type</th>
              <th className="p-3 text-right">Opening</th><th className="p-3 text-right">In</th>
              <th className="p-3 text-right">Out</th><th className="p-3 text-right">Closing</th>
              <th className="p-3 text-right">Value</th><th className="p-3">Remarks</th>
            </tr></thead>
            <tbody>
              {ledger.map((l: any) => (
                <tr key={l.id} className="border-b last:border-0 hover:bg-muted/30">
                  <td className="p-3 text-xs">{l.transactionDate}</td>
                  <td className="p-3 font-medium text-xs">{l.itemName || `#${l.itemId}`}</td>
                  <td className="p-3 text-xs">{l.branchName || "-"}</td>
                  <td className="p-3 font-mono text-xs">{l.batchNo || "-"}</td>
                  <td className="p-3"><StatusBadge status={l.transactionType} /></td>
                  <td className="p-3 text-right text-xs text-muted-foreground">{l.openingQty ?? "-"}</td>
                  <td className="p-3 text-right text-green-600 font-medium">{l.quantityIn > 0 ? `+${l.quantityIn}` : "-"}</td>
                  <td className="p-3 text-right text-red-600 font-medium">{l.quantityOut > 0 ? `-${l.quantityOut}` : "-"}</td>
                  <td className="p-3 text-right font-medium">{l.closingQty ?? l.balanceQty}</td>
                  <td className="p-3 text-right text-xs">{l.totalValue ? `Rs ${parseFloat(l.totalValue).toLocaleString()}` : "-"}</td>
                  <td className="p-3 text-muted-foreground text-xs max-w-[200px] truncate">{l.remarks || "-"}</td>
                </tr>
              ))}
              {ledger.length === 0 && <tr><td colSpan={11} className="p-6 text-center text-muted-foreground">No transactions</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      <div className="flex items-center justify-between">
        <p className="text-xs text-muted-foreground">{view === "balance" ? stock.length : ledger.length} records -- Valuation: Weighted Average Cost (WAC)</p>
      </div>
    </div>
  );
}

// ────────── Transfers Tab ──────────
function TransfersTab() {
  const [statusFilter, setStatusFilter] = useState("all");
  const { data: transfers = [] } = useFetch<any[]>(["inv-transfers", statusFilter], `/inventory/transfers${statusFilter !== "all" ? `?status=${statusFilter}` : ""}`);
  const { data: branches = [] } = useFetch<any[]>(["branches-list"], "/inventory/branches");
  const { data: allItems = [] } = useFetch<any[]>(["inv-items-all"], "/inventory/items");
  const [view, setView] = useState<"list" | "create" | "detail">("list");
  const [detailTransfer, setDetailTransfer] = useState<any>(null);
  const [itemSearch, setItemSearch] = useState("");
  const qc = useQueryClient();

  const [form, setForm] = useState({ fromBranchId: "", toBranchId: "", transferType: "push" as "push" | "request", transferDate: new Date().toISOString().split("T")[0], requestedBy: "", remarks: "" });
  const [lineItems, setLineItems] = useState<{ itemId: number; itemName: string; qty: number; batchNo: string; expiryDate: string }[]>([]);

  const createMutation = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/inventory/transfers`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => { if (!r.ok) return r.json().then(e => { throw new Error(e.error); }); return r.json(); }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["inv-transfers"] }); setView("list"); resetForm(); },
    onError: (err: any) => alert(err.message),
  });

  const actionMutation = useMutation({
    mutationFn: ({ id, action, payload }: { id: number; action: string; payload: any }) =>
      authFetch(`${API}/inventory/transfers/${id}/${action}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }).then(r => { if (!r.ok) return r.json().then(e => { throw new Error(e.error); }); return r.json(); }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["inv-transfers"] });
      qc.invalidateQueries({ queryKey: ["inv-stock"] });
      qc.invalidateQueries({ queryKey: ["inv-ledger"] });
      qc.invalidateQueries({ queryKey: ["inv-stock-summary"] });
      setDetailTransfer(null); setView("list");
    },
    onError: (err: any) => alert(err.message),
  });

  const resetForm = () => {
    setForm({ fromBranchId: "", toBranchId: "", transferType: "push", transferDate: new Date().toISOString().split("T")[0], requestedBy: "", remarks: "" });
    setLineItems([]); setItemSearch("");
  };

  const addItem = (item: any) => {
    if (lineItems.find(i => i.itemId === item.id)) return;
    setLineItems([...lineItems, { itemId: item.id, itemName: item.name, qty: 1, batchNo: "", expiryDate: "" }]);
  };

  const filteredSearchItems = allItems.filter((it: any) =>
    (it.name?.toLowerCase().includes(itemSearch.toLowerCase()) || it.itemCode?.toLowerCase().includes(itemSearch.toLowerCase()) || it.barcode?.toLowerCase().includes(itemSearch.toLowerCase())) &&
    !lineItems.find(i => i.itemId === it.id)
  ).slice(0, 8);

  const handleCreate = () => {
    if (!form.fromBranchId || !form.toBranchId || !form.requestedBy || lineItems.length === 0) return;
    createMutation.mutate({
      fromBranchId: parseInt(form.fromBranchId), toBranchId: parseInt(form.toBranchId),
      transferType: form.transferType, transferDate: form.transferDate,
      requestedBy: form.requestedBy, remarks: form.remarks || undefined,
      items: lineItems.map(it => ({
        itemId: it.itemId, itemName: it.itemName, qty: it.qty,
        batchNo: it.batchNo || undefined, expiryDate: it.expiryDate || undefined,
      })),
    });
  };

  const openDetail = (t: any) => { setDetailTransfer(t); setView("detail"); };

  const statusFlow: Record<string, string> = { requested: "Pending Approval", approved: "Ready to Dispatch", dispatched: "In Transit", received: "Completed", rejected: "Rejected" };

  if (view === "create") {
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Create Stock Transfer</h3>
          <Button variant="outline" size="sm" onClick={() => { setView("list"); resetForm(); }}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
        </div>

        <div className="flex gap-2 mb-2">
          <button className={`px-3 py-1.5 text-xs font-medium rounded border ${form.transferType === "push" ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`} onClick={() => setForm({ ...form, transferType: "push" })}>Push Stock (Central to Branch)</button>
          <button className={`px-3 py-1.5 text-xs font-medium rounded border ${form.transferType === "request" ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`} onClick={() => setForm({ ...form, transferType: "request" })}>Request Stock (Branch Request)</button>
        </div>

        {form.transferType === "push" && (
          <div className="bg-blue-50 border border-blue-200 rounded-lg p-3 text-xs text-blue-800">
            Push transfers from central store are auto-approved. Select source and destination branches, then dispatch.
          </div>
        )}
        {form.transferType === "request" && (
          <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-800">
            Branch requests require approval from the source branch before dispatch.
          </div>
        )}

        <div className="grid grid-cols-2 gap-4">
          <div>
            <Label className="text-xs">From Branch (Source) *</Label>
            <Select value={form.fromBranchId} onValueChange={v => setForm({ ...form, fromBranchId: v })}>
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select source branch" /></SelectTrigger>
              <SelectContent>{branches.map((b: any) => <SelectItem key={b.id} value={String(b.id)}>{b.name}{b.isCentralWarehouse ? " (Central)" : ""}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">To Branch (Destination) *</Label>
            <Select value={form.toBranchId} onValueChange={v => setForm({ ...form, toBranchId: v })}>
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select destination branch" /></SelectTrigger>
              <SelectContent>{branches.filter((b: any) => String(b.id) !== form.fromBranchId).map((b: any) => <SelectItem key={b.id} value={String(b.id)}>{b.name}{b.isCentralWarehouse ? " (Central)" : ""}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">{form.transferType === "push" ? "Initiated By" : "Requested By"} *</Label>
            <Input value={form.requestedBy} onChange={e => setForm({ ...form, requestedBy: e.target.value })} className="mt-1" />
          </div>
          <div>
            <Label className="text-xs">Transfer Date *</Label>
            <Input type="date" value={form.transferDate} onChange={e => setForm({ ...form, transferDate: e.target.value })} className="mt-1" />
          </div>
        </div>
        <div>
          <Label className="text-xs">Remarks</Label>
          <Textarea value={form.remarks} onChange={e => setForm({ ...form, remarks: e.target.value })} rows={2} className="mt-1" />
        </div>

        <div className="border-t pt-4">
          <h4 className="text-sm font-semibold mb-3">Items to Transfer ({lineItems.length})</h4>
          <div className="relative mb-3">
            <div className="flex gap-2 items-center">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                <Input value={itemSearch} onChange={e => setItemSearch(e.target.value)} placeholder="Search items or scan barcode..." className="pl-9 h-9 text-sm" />
              </div>
              <BarcodeScanner onScan={(code) => {
                const match = allItems.find((it: any) => it.barcode === code || it.itemCode === code);
                if (match) { addItem(match); }
                else { setItemSearch(code); }
              }} buttonSize="sm" buttonVariant="outline" label="Scan" />
            </div>
            {itemSearch && filteredSearchItems.length > 0 && (
              <div className="absolute z-10 w-full mt-1 bg-white border rounded-lg shadow-lg max-h-48 overflow-y-auto">
                {filteredSearchItems.map((it: any) => (
                  <div key={it.id} className="flex items-center justify-between px-3 py-2 text-xs hover:bg-muted/30 cursor-pointer border-b last:border-0" onClick={() => { addItem(it); setItemSearch(""); }}>
                    <span className="font-mono text-muted-foreground mr-2">{it.itemCode}</span>
                    <span className="flex-1">{it.name}</span>
                    <span className="text-muted-foreground">{it.unitOfMeasure}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {lineItems.length > 0 && (
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-sm">
                <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                  <th className="p-2.5">Item</th><th className="p-2.5 text-right">Qty</th><th className="p-2.5">Batch</th><th className="p-2.5 w-8"></th>
                </tr></thead>
                <tbody>
                  {lineItems.map((it, idx) => (
                    <tr key={it.itemId} className="border-b last:border-0">
                      <td className="p-2.5 font-medium text-xs">{it.itemName}</td>
                      <td className="p-2.5 text-right">
                        <Input type="number" value={it.qty} min={1} onChange={e => { const items = [...lineItems]; items[idx].qty = Math.max(1, parseInt(e.target.value) || 1); setLineItems(items); }} className="w-20 h-7 text-xs text-right ml-auto" />
                      </td>
                      <td className="p-2.5">
                        <Input value={it.batchNo} onChange={e => { const items = [...lineItems]; items[idx].batchNo = e.target.value; setLineItems(items); }} className="w-28 h-7 text-xs" placeholder="Optional" />
                      </td>
                      <td className="p-2.5"><Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={() => setLineItems(lineItems.filter((_, i) => i !== idx))}><X className="h-3 w-3" /></Button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 pt-2 border-t">
          <Button variant="outline" onClick={() => { setView("list"); resetForm(); }}>Cancel</Button>
          <Button onClick={handleCreate} disabled={!form.fromBranchId || !form.toBranchId || !form.requestedBy || lineItems.length === 0 || createMutation.isPending}>
            {createMutation.isPending ? "Creating..." : `Create ${form.transferType === "push" ? "Push" : "Request"} Transfer`}
          </Button>
        </div>
      </div>
    );
  }

  if (view === "detail" && detailTransfer) {
    const t = detailTransfer;
    const items = (t.items || []) as any[];
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Transfer: {t.transferNumber}</h3>
          <Button variant="outline" size="sm" onClick={() => { setView("list"); setDetailTransfer(null); }}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
        </div>

        <div className="grid grid-cols-4 gap-4 bg-muted/30 rounded-lg p-4 text-sm">
          <div><span className="text-xs text-muted-foreground block">From</span><span className="font-medium">{t.fromBranchName}</span></div>
          <div><span className="text-xs text-muted-foreground block">To</span><span className="font-medium">{t.toBranchName}</span></div>
          <div><span className="text-xs text-muted-foreground block">Type</span>
            <span className={`text-xs px-1.5 py-0.5 rounded ${t.transferType === "push" ? "bg-blue-100 text-blue-700" : "bg-amber-100 text-amber-700"}`}>{t.transferType === "push" ? "Push (Central)" : "Request"}</span>
          </div>
          <div><span className="text-xs text-muted-foreground block">Status</span><StatusBadge status={t.status} /></div>
          <div><span className="text-xs text-muted-foreground block">Transfer Date</span>{t.transferDate}</div>
          <div><span className="text-xs text-muted-foreground block">Requested By</span>{t.requestedBy || "-"}</div>
          {t.approvedBy && <div><span className="text-xs text-muted-foreground block">Approved By</span>{t.approvedBy}</div>}
          {t.dispatchedBy && <div><span className="text-xs text-muted-foreground block">Dispatched By</span>{t.dispatchedBy}</div>}
          {t.receivedBy && <div><span className="text-xs text-muted-foreground block">Received By</span>{t.receivedBy}</div>}
          {t.rejectionReason && <div className="col-span-4"><span className="text-xs text-muted-foreground block">Rejection Reason</span><span className="text-red-600">{t.rejectionReason}</span></div>}
          {t.remarks && <div className="col-span-4"><span className="text-xs text-muted-foreground block">Remarks</span>{t.remarks}</div>}
        </div>

        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          <span>Workflow: </span>
          {["requested", "approved", "dispatched", "received"].map((s, idx) => (
            <span key={s} className="flex items-center gap-1">
              {idx > 0 && <ChevronRight className="h-3 w-3" />}
              <span className={`px-2 py-0.5 rounded ${t.status === s ? "bg-primary text-primary-foreground font-medium" : t.status === "rejected" && s === "requested" ? "bg-red-100 text-red-700" : ["requested", "approved", "dispatched", "received"].indexOf(t.status) > idx ? "bg-green-100 text-green-700" : "bg-muted"}`}>
                {statusFlow[s]}
              </span>
            </span>
          ))}
        </div>

        <div>
          <h4 className="text-sm font-semibold mb-2">Transfer Items ({items.length})</h4>
          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                <th className="p-2.5">#</th><th className="p-2.5">Item</th><th className="p-2.5 text-right">Qty</th>
                <th className="p-2.5">Batch</th><th className="p-2.5">Expiry</th>
              </tr></thead>
              <tbody>
                {items.map((it: any, idx: number) => (
                  <tr key={idx} className="border-b last:border-0">
                    <td className="p-2.5 text-xs text-muted-foreground">{idx + 1}</td>
                    <td className="p-2.5 font-medium">{it.itemName}</td>
                    <td className="p-2.5 text-right font-medium">{it.qty}</td>
                    <td className="p-2.5 font-mono text-xs">{it.batchNo || "-"}</td>
                    <td className="p-2.5 text-xs">{it.expiryDate || "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {t.status !== "received" && t.status !== "rejected" && (
          <div className="flex justify-end gap-2 border-t pt-4">
            {t.status === "requested" && (
              <>
                <Button variant="outline" className="text-red-600 border-red-200" onClick={() => {
                  const reason = prompt("Rejection reason:");
                  if (reason) actionMutation.mutate({ id: t.id, action: "reject", payload: { rejectedBy: "Admin", reason } });
                }} disabled={actionMutation.isPending}><XCircle className="h-3.5 w-3.5 mr-1" />Reject</Button>
                <Button onClick={() => actionMutation.mutate({ id: t.id, action: "approve", payload: { approvedBy: "Admin" } })} disabled={actionMutation.isPending}>
                  <CheckCircle className="h-3.5 w-3.5 mr-1" />{actionMutation.isPending ? "Processing..." : "Approve Request"}
                </Button>
              </>
            )}
            {t.status === "approved" && (
              <Button onClick={() => actionMutation.mutate({ id: t.id, action: "dispatch", payload: { dispatchedBy: "Store Keeper" } })} disabled={actionMutation.isPending}>
                <Truck className="h-3.5 w-3.5 mr-1" />{actionMutation.isPending ? "Processing..." : "Mark as Dispatched"}
              </Button>
            )}
            {t.status === "dispatched" && (
              <Button onClick={() => actionMutation.mutate({ id: t.id, action: "receive", payload: { receivedBy: "Branch Store" } })} disabled={actionMutation.isPending}>
                <CheckCircle className="h-3.5 w-3.5 mr-1" />{actionMutation.isPending ? "Processing..." : "Confirm Received"}
              </Button>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <p className="text-sm text-muted-foreground">{transfers.length} transfers</p>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="h-8 w-36 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Status</SelectItem>
              <SelectItem value="requested">Requested</SelectItem>
              <SelectItem value="approved">Approved</SelectItem>
              <SelectItem value="dispatched">Dispatched</SelectItem>
              <SelectItem value="received">Received</SelectItem>
              <SelectItem value="rejected">Rejected</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Button size="sm" className="h-8 text-xs" onClick={() => setView("create")}>
          <Plus className="h-3.5 w-3.5 mr-1" />New Transfer
        </Button>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
            <th className="p-3">Transfer #</th><th className="p-3">Type</th><th className="p-3">From</th><th className="p-3">To</th>
            <th className="p-3">Date</th><th className="p-3">Items</th><th className="p-3">Status</th>
            <th className="p-3">Requested By</th><th className="p-3">Actions</th>
          </tr></thead>
          <tbody>
            {transfers.length === 0 && <tr><td colSpan={9} className="p-8 text-center text-muted-foreground">No transfers</td></tr>}
            {transfers.map((t: any) => (
              <tr key={t.id} className="border-b last:border-0 hover:bg-muted/30 cursor-pointer" onClick={() => openDetail(t)}>
                <td className="p-3 font-mono text-xs">{t.transferNumber}</td>
                <td className="p-3">
                  <span className={`text-xs px-1.5 py-0.5 rounded ${t.transferType === "push" ? "bg-blue-100 text-blue-700" : "bg-amber-100 text-amber-700"}`}>
                    {t.transferType === "push" ? "Push" : "Request"}
                  </span>
                </td>
                <td className="p-3">{t.fromBranchName}</td>
                <td className="p-3">{t.toBranchName}</td>
                <td className="p-3 text-xs">{t.transferDate}</td>
                <td className="p-3">{(t.items || []).length} items</td>
                <td className="p-3"><StatusBadge status={t.status} /></td>
                <td className="p-3 text-xs">{t.requestedBy || "-"}</td>
                <td className="p-3" onClick={e => e.stopPropagation()}>
                  <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => openDetail(t)}><Eye className="h-3 w-3" /></Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ────────── Disposal Tab ──────────
const BMW_CATEGORIES = [
  { code: "yellow", label: "Yellow - Incineration (Human tissue, blood, body fluids)" },
  { code: "red", label: "Red - Autoclaving (Contaminated waste, tubing, catheters)" },
  { code: "white", label: "White (Translucent) - Sharps (Needles, syringes, blades)" },
  { code: "blue", label: "Blue - Recyclable (Glassware, metallic implants)" },
  { code: "cytotoxic", label: "Cytotoxic Waste (Chemotherapy drugs, Schedule I)" },
  { code: "chemical", label: "Chemical Waste (Lab reagents, disinfectants)" },
  { code: "general", label: "General / Non-hazardous (Packaging, paper, food)" },
];

const DISPOSAL_TYPES = [
  { code: "expired", label: "Expired" },
  { code: "damaged", label: "Damaged" },
  { code: "recalled", label: "Recalled" },
  { code: "condemned", label: "Condemned" },
];

function DisposalTab() {
  const [view, setView] = useState<"list" | "create" | "detail">("list");
  const [detailData, setDetailData] = useState<any>(null);
  const { data: disposals = [] } = useFetch<any[]>(["inv-disposals"], "/inventory/disposals");
  const { data: branches = [] } = useFetch<any[]>(["branches-list"], "/inventory/branches");
  const { data: itemsData = [] } = useFetch<any[]>(["inv-items-all"], "/inventory/items");
  const { data: stock = [] } = useFetch<any[]>(["inv-stock-all"], "/inventory/stock");
  const qc = useQueryClient();

  const [form, setForm] = useState({
    disposalDate: new Date().toISOString().split("T")[0],
    disposalType: "expired" as string,
    branchId: "",
    bmwCategory: "",
    disposedBy: "",
    remarks: "",
  });
  const [dispItems, setDispItems] = useState<{ itemId: number; itemName: string; qty: number; batchNo: string; expiryDate: string; unitCost: string; reason: string; bmwCategory: string }[]>([]);
  const [itemSearch, setItemSearch] = useState("");

  const resetForm = () => {
    setForm({ disposalDate: new Date().toISOString().split("T")[0], disposalType: "expired", branchId: "", bmwCategory: "", disposedBy: "", remarks: "" });
    setDispItems([]);
    setItemSearch("");
  };

  const createMutation = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/inventory/disposals`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => { if (!r.ok) return r.json().then(e => { throw new Error(e.error); }); return r.json(); }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["inv-disposals"] }); qc.invalidateQueries({ queryKey: ["inv-stock"] }); setView("list"); resetForm(); },
    onError: (err: any) => alert(err.message),
  });

  const approveMutation = useMutation({
    mutationFn: ({ id, approvedBy }: { id: number; approvedBy: string }) =>
      authFetch(`${API}/inventory/disposals/${id}/approve`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ approvedBy }) }).then(r => { if (!r.ok) return r.json().then(e => { throw new Error(e.error); }); return r.json(); }),
    onSuccess: (data) => { qc.invalidateQueries({ queryKey: ["inv-disposals"] }); qc.invalidateQueries({ queryKey: ["inv-stock"] }); qc.invalidateQueries({ queryKey: ["inv-ledger"] }); setDetailData(data); },
    onError: (err: any) => alert(err.message),
  });

  const rejectMutation = useMutation({
    mutationFn: ({ id, rejectedBy, rejectionReason }: { id: number; rejectedBy: string; rejectionReason?: string }) =>
      authFetch(`${API}/inventory/disposals/${id}/reject`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rejectedBy, rejectionReason }) }).then(r => { if (!r.ok) return r.json().then(e => { throw new Error(e.error); }); return r.json(); }),
    onSuccess: (data) => { qc.invalidateQueries({ queryKey: ["inv-disposals"] }); setDetailData(data); },
    onError: (err: any) => alert(err.message),
  });

  const addItemFromStock = (s: any) => {
    if (dispItems.find(di => di.itemId === s.itemId && di.batchNo === (s.batchNo || ""))) return;
    setDispItems([...dispItems, {
      itemId: s.itemId, itemName: s.itemName, qty: Math.min(1, s.currentQty),
      batchNo: s.batchNo || "", expiryDate: s.expiryDate || "",
      unitCost: s.unitCost || "0", reason: form.disposalType === "expired" ? "Short expiry / expired" : "",
      bmwCategory: form.bmwCategory || "",
    }]);
    setItemSearch("");
  };

  const updateDispItem = (idx: number, field: string, value: any) => {
    setDispItems(prev => prev.map((it, i) => i === idx ? { ...it, [field]: value } : it));
  };

  const totalWriteOff = dispItems.reduce((s, it) => s + it.qty * parseFloat(it.unitCost || "0"), 0);

  const filteredStock = stock.filter((s: any) =>
    (s.itemName?.toLowerCase().includes(itemSearch.toLowerCase()) || s.itemCode?.toLowerCase().includes(itemSearch.toLowerCase())) &&
    s.currentQty > 0
  ).slice(0, 10);

  if (view === "detail" && detailData) {
    const d = detailData;
    const items = (d.items || []) as any[];
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Disposal Note: {d.disposalNumber}</h3>
          <div className="flex items-center gap-2">
            {d.status === "approved" && d.certificateNumber && (
              <Button variant="outline" size="sm" onClick={() => window.open(`${API}/inventory/disposals/${d.id}/certificate`, "_blank")}>
                <Printer className="h-3.5 w-3.5 mr-1" />Certificate
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={() => setView("list")}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 bg-muted/30 rounded-lg p-4 text-xs">
          <div><span className="text-muted-foreground">Date</span><p className="font-medium mt-0.5">{d.disposalDate}</p></div>
          <div><span className="text-muted-foreground">Type</span><p className="font-medium mt-0.5 capitalize">{d.disposalType}</p></div>
          <div><span className="text-muted-foreground">Branch</span><p className="font-medium mt-0.5">{d.branchName || "Main"}</p></div>
          <div><span className="text-muted-foreground">Status</span><p className="mt-0.5"><StatusBadge status={d.status} /></p></div>
          <div><span className="text-muted-foreground">Disposed By</span><p className="font-medium mt-0.5">{d.disposedBy || "-"}</p></div>
          <div><span className="text-muted-foreground">BMW Category</span><p className="font-medium mt-0.5">{BMW_CATEGORIES.find(c => c.code === d.bmwCategory)?.label || d.bmwCategory || "N/A"}</p></div>
          <div><span className="text-muted-foreground">Write-off Value</span><p className="font-medium mt-0.5 text-red-700">Rs {parseFloat(d.writeOffValue || "0").toLocaleString()}</p></div>
          {d.certificateNumber && <div><span className="text-muted-foreground">Certificate #</span><p className="font-medium mt-0.5">{d.certificateNumber}</p></div>}
          {d.approvedBy && <div><span className="text-muted-foreground">Approved By</span><p className="font-medium mt-0.5">{d.approvedBy}</p></div>}
          {d.approvedAt && <div><span className="text-muted-foreground">Approved On</span><p className="font-medium mt-0.5">{new Date(d.approvedAt).toLocaleDateString()}</p></div>}
          {d.rejectedBy && <div><span className="text-muted-foreground">Rejected By</span><p className="font-medium mt-0.5 text-red-700">{d.rejectedBy}</p></div>}
          {d.rejectionReason && <div className="col-span-2"><span className="text-muted-foreground">Rejection Reason</span><p className="font-medium mt-0.5 text-red-700">{d.rejectionReason}</p></div>}
        </div>

        {d.remarks && <div className="bg-muted/20 rounded-lg p-3 text-xs"><span className="text-muted-foreground">Remarks:</span> {d.remarks}</div>}

        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
              <th className="p-2.5">#</th><th className="p-2.5">Item</th><th className="p-2.5">Batch</th>
              <th className="p-2.5">Expiry</th><th className="p-2.5 text-right">Qty</th>
              <th className="p-2.5 text-right">Value</th><th className="p-2.5">Reason</th><th className="p-2.5">BMW Cat.</th>
            </tr></thead>
            <tbody>
              {items.map((it: any, idx: number) => (
                <tr key={idx} className="border-b last:border-0">
                  <td className="p-2.5 text-xs text-muted-foreground">{idx + 1}</td>
                  <td className="p-2.5 font-medium">{it.itemName}</td>
                  <td className="p-2.5 text-xs font-mono">{it.batchNo || "-"}</td>
                  <td className="p-2.5 text-xs">{it.expiryDate || "-"}</td>
                  <td className="p-2.5 text-right">{it.qty}</td>
                  <td className="p-2.5 text-right text-xs">Rs {(it.qty * parseFloat(it.unitCost || "0")).toFixed(2)}</td>
                  <td className="p-2.5 text-xs">{it.reason}</td>
                  <td className="p-2.5 text-xs">{BMW_CATEGORIES.find(c => c.code === it.bmwCategory)?.label?.split(" - ")[0] || it.bmwCategory || "-"}</td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr className="bg-muted/30 font-medium">
              <td colSpan={4} className="p-2.5 text-right text-xs">Total Write-off</td>
              <td className="p-2.5 text-right">{items.reduce((s: number, it: any) => s + it.qty, 0)}</td>
              <td className="p-2.5 text-right text-red-700">Rs {parseFloat(d.writeOffValue || "0").toLocaleString()}</td>
              <td colSpan={2}></td>
            </tr></tfoot>
          </table>
        </div>

        {d.status === "pending" && (
          <div className="flex items-center gap-2">
            <Button size="sm" onClick={() => approveMutation.mutate({ id: d.id, approvedBy: "Branch Manager" })}>
              <CheckCircle className="h-3.5 w-3.5 mr-1" />Approve & Write-off
            </Button>
            <Button size="sm" variant="destructive" onClick={() => {
              const reason = prompt("Rejection reason (optional):");
              rejectMutation.mutate({ id: d.id, rejectedBy: "Branch Manager", rejectionReason: reason || undefined });
            }}>
              <XCircle className="h-3.5 w-3.5 mr-1" />Reject
            </Button>
          </div>
        )}
      </div>
    );
  }

  if (view === "create") {
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Create Disposal Note</h3>
          <Button variant="outline" size="sm" onClick={() => { setView("list"); resetForm(); }}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Cancel</Button>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
          <div>
            <Label className="text-xs">Disposal Date</Label>
            <Input type="date" value={form.disposalDate} onChange={e => setForm({ ...form, disposalDate: e.target.value })} className="h-9 text-sm" />
          </div>
          <div>
            <Label className="text-xs">Disposal Type</Label>
            <Select value={form.disposalType} onValueChange={v => setForm({ ...form, disposalType: v })}>
              <SelectTrigger className="h-9 text-sm"><SelectValue /></SelectTrigger>
              <SelectContent>
                {DISPOSAL_TYPES.map(dt => <SelectItem key={dt.code} value={dt.code}>{dt.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Branch</Label>
            <Select value={form.branchId || "none"} onValueChange={v => setForm({ ...form, branchId: v === "none" ? "" : v })}>
              <SelectTrigger className="h-9 text-sm"><SelectValue placeholder="Select branch" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">-- Main Store --</SelectItem>
                {branches.map((b: any) => <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">BMW Category (per BMW Rules 2016)</Label>
            <Select value={form.bmwCategory || "none"} onValueChange={v => setForm({ ...form, bmwCategory: v === "none" ? "" : v })}>
              <SelectTrigger className="h-9 text-sm"><SelectValue placeholder="Select BMW category" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">-- Not Applicable --</SelectItem>
                {BMW_CATEGORIES.map(c => <SelectItem key={c.code} value={c.code}>{c.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Disposed By</Label>
            <Input value={form.disposedBy} onChange={e => setForm({ ...form, disposedBy: e.target.value })} placeholder="Name of person disposing" className="h-9 text-sm" />
          </div>
          <div>
            <Label className="text-xs">Remarks</Label>
            <Input value={form.remarks} onChange={e => setForm({ ...form, remarks: e.target.value })} placeholder="Optional notes" className="h-9 text-sm" />
          </div>
        </div>

        <div>
          <h4 className="text-sm font-semibold mb-3">Items for Disposal</h4>
          <div className="relative mb-3">
            <div className="flex gap-2 items-center">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                <Input value={itemSearch} onChange={e => setItemSearch(e.target.value)} placeholder="Search stock items or scan barcode..." className="pl-9 h-9 text-sm" />
              </div>
              <BarcodeScanner onScan={(code) => setItemSearch(code)} buttonSize="sm" buttonVariant="outline" label="Scan" />
            </div>
            {itemSearch && filteredStock.length > 0 && (
              <div className="absolute z-10 w-full mt-1 bg-white border rounded-lg shadow-lg max-h-56 overflow-y-auto">
                {filteredStock.map((s: any) => (
                  <div key={`${s.itemId}-${s.batchNo}`} className="flex items-center justify-between px-3 py-2 text-xs hover:bg-muted/30 cursor-pointer border-b last:border-0" onClick={() => addItemFromStock(s)}>
                    <div className="flex-1">
                      <span className="font-mono text-muted-foreground mr-2">{s.itemCode}</span>
                      <span>{s.itemName}</span>
                    </div>
                    <div className="flex items-center gap-3 text-muted-foreground">
                      {s.batchNo && <span className="font-mono">{s.batchNo}</span>}
                      {s.expiryDate && <span className={new Date(s.expiryDate) < new Date() ? "text-red-600 font-semibold" : ""}>{s.expiryDate}</span>}
                      <span>Qty: {s.currentQty}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {dispItems.length > 0 ? (
          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                <th className="p-2.5">Item</th><th className="p-2.5">Batch</th><th className="p-2.5">Expiry</th>
                <th className="p-2.5 text-right">Qty</th><th className="p-2.5 text-right">Unit Cost</th>
                <th className="p-2.5 text-right">Value</th><th className="p-2.5">Reason</th><th className="p-2.5">BMW Cat.</th><th className="p-2.5 w-8"></th>
              </tr></thead>
              <tbody>
                {dispItems.map((it, idx) => (
                  <tr key={idx} className="border-b last:border-0">
                    <td className="p-2.5 font-medium text-xs">{it.itemName}</td>
                    <td className="p-2.5 font-mono text-xs">{it.batchNo || "-"}</td>
                    <td className="p-2.5 text-xs">{it.expiryDate || "-"}</td>
                    <td className="p-2.5"><Input type="number" min={1} value={it.qty} onChange={e => updateDispItem(idx, "qty", parseInt(e.target.value) || 1)} className="w-20 h-7 text-xs text-right" /></td>
                    <td className="p-2.5 text-right text-xs">Rs {parseFloat(it.unitCost).toFixed(2)}</td>
                    <td className="p-2.5 text-right text-xs text-red-700">Rs {(it.qty * parseFloat(it.unitCost)).toFixed(2)}</td>
                    <td className="p-2.5"><Input value={it.reason} onChange={e => updateDispItem(idx, "reason", e.target.value)} placeholder="Reason..." className="h-7 text-xs w-40" /></td>
                    <td className="p-2.5">
                      <Select value={it.bmwCategory || "none"} onValueChange={v => updateDispItem(idx, "bmwCategory", v === "none" ? "" : v)}>
                        <SelectTrigger className="h-7 text-xs w-28"><SelectValue placeholder="BMW" /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">N/A</SelectItem>
                          {BMW_CATEGORIES.map(c => <SelectItem key={c.code} value={c.code}>{c.label.split(" - ")[0]}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </td>
                    <td className="p-2.5"><button onClick={() => setDispItems(prev => prev.filter((_, i) => i !== idx))} className="text-red-500 hover:text-red-700"><X className="h-3.5 w-3.5" /></button></td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr className="bg-muted/30 font-medium">
                <td colSpan={3} className="p-2.5 text-right text-xs">Total Write-off</td>
                <td className="p-2.5 text-right">{dispItems.reduce((s, it) => s + it.qty, 0)}</td>
                <td className="p-2.5"></td>
                <td className="p-2.5 text-right text-red-700 font-bold">Rs {totalWriteOff.toFixed(2)}</td>
                <td colSpan={3}></td>
              </tr></tfoot>
            </table>
          </div>
        ) : (
          <div className="border rounded-lg p-8 text-center text-muted-foreground text-sm">Search and add stock items for disposal above</div>
        )}

        <div className="flex items-center gap-2 pt-2">
          <Button disabled={dispItems.length === 0 || !form.disposedBy || createMutation.isPending} onClick={() => {
            createMutation.mutate({
              ...form,
              branchId: form.branchId ? parseInt(form.branchId) : undefined,
              bmwCategory: form.bmwCategory || undefined,
              items: dispItems,
            });
          }}>
            {createMutation.isPending ? "Creating..." : "Submit for Approval"}
          </Button>
          <span className="text-xs text-muted-foreground">Requires branch manager approval for financial write-off</span>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-base font-semibold">Disposal Notes</h3>
          <span className="text-xs text-muted-foreground">({disposals.length} records)</span>
        </div>
        <Button size="sm" className="h-8 text-xs" onClick={() => { resetForm(); setView("create"); }}><Plus className="h-3.5 w-3.5 mr-1" />New Disposal</Button>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
            <th className="p-3">Disposal #</th><th className="p-3">Date</th><th className="p-3">Type</th>
            <th className="p-3">Branch</th><th className="p-3">BMW Cat.</th>
            <th className="p-3 text-right">Items</th><th className="p-3 text-right">Write-off</th>
            <th className="p-3">Status</th><th className="p-3">Certificate</th>
          </tr></thead>
          <tbody>
            {disposals.map((d: any) => (
              <tr key={d.id} className="border-b last:border-0 hover:bg-muted/20 cursor-pointer" onClick={() => { authFetch(`${API}/inventory/disposals/${d.id}`).then(r => r.json()).then(data => { setDetailData(data); setView("detail"); }); }}>
                <td className="p-3 font-mono text-xs font-medium">{d.disposalNumber}</td>
                <td className="p-3 text-xs">{d.disposalDate}</td>
                <td className="p-3">
                  <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                    d.disposalType === "expired" ? "bg-red-100 text-red-800" :
                    d.disposalType === "damaged" ? "bg-orange-100 text-orange-800" :
                    d.disposalType === "recalled" ? "bg-purple-100 text-purple-800" :
                    "bg-gray-100 text-gray-800"
                  }`}>{d.disposalType}</span>
                </td>
                <td className="p-3 text-xs">{d.branchName || "Main"}</td>
                <td className="p-3 text-xs">{BMW_CATEGORIES.find(c => c.code === d.bmwCategory)?.label?.split(" -")[0] || "-"}</td>
                <td className="p-3 text-right text-xs">{(d.items || []).length}</td>
                <td className="p-3 text-right text-xs text-red-700 font-medium">Rs {parseFloat(d.writeOffValue || "0").toLocaleString()}</td>
                <td className="p-3"><StatusBadge status={d.status} /></td>
                <td className="p-3 text-xs font-mono">{d.certificateNumber || "-"}</td>
              </tr>
            ))}
            {disposals.length === 0 && <tr><td colSpan={9} className="p-6 text-center text-muted-foreground">No disposal records. Create one to begin tracking write-offs.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ────────── Reports Tab ──────────
const REPORT_LIST = [
  { id: "stock-ledger", label: "Stock Ledger", desc: "Transaction-wise ledger with date range, item & branch filters" },
  { id: "stock-statement", label: "Stock Statement", desc: "Item-wise current stock position with valuation" },
  { id: "expiry", label: "Expiry Report", desc: "Batch-wise expiry tracking with risk classification" },
  { id: "indent-status", label: "Indent Status", desc: "Indent tracking by status, priority & date range" },
  { id: "po-status", label: "PO Status", desc: "Purchase order tracking -- open, partial, closed" },
  { id: "grn", label: "GRN Report", desc: "Goods received notes -- vendor-wise, date-wise" },
  { id: "issue", label: "Issue Report", desc: "Department-wise and patient-wise issuance" },
  { id: "slow-moving", label: "Slow / Non-moving Stock", desc: "Items with no consumption in configurable period" },
  { id: "transfer", label: "Transfer Report", desc: "Inter-branch and department transfer history" },
  { id: "disposal", label: "Disposal / Write-off", desc: "Disposal notes with BMW category & write-off value" },
  { id: "abc-analysis", label: "ABC Analysis", desc: "Pareto classification by consumption value" },
  { id: "vendor-performance", label: "Vendor Performance", desc: "Delivery, quality and value analysis per vendor" },
];

const GST_REPORT_LIST = [
  { id: "purchase-register", label: "Purchase Register", desc: "GSTR-2A reconciliation ready -- invoice-wise purchase data with GST breakup" },
  { id: "purchase-register-hsn", label: "HSN-wise Summary", desc: "HSN code grouped purchase summary for GST returns" },
  { id: "itc-tracking", label: "ITC Tracking", desc: "Input Tax Credit claiming, reversal & GSTR-2A match status" },
  { id: "itc-summary", label: "ITC Period Summary", desc: "Financial year / return period wise ITC summary" },
  { id: "gst-rate-summary", label: "GST Rate Summary", desc: "Rate-wise (0%, 5%, 12%, 18%, 28%) tax aggregation" },
  { id: "hsn-item-map", label: "HSN/SAC Mapping", desc: "Item master with HSN code and GST rate coverage" },
];

type ReportColumn = { key: string; label: string; align?: string; render?: (v: any, row: any) => React.ReactNode };

function getPlainValue(col: ReportColumn, row: any): string | number {
  if (col.key === "item_count_calc") return Array.isArray(row.items) ? row.items.length : 0;
  if (col.key === "total_qty_calc") {
    const items = Array.isArray(row.items) ? row.items : [];
    return items.reduce((s: number, it: any) => s + (it.quantity || it.qty || 0), 0);
  }
  const v = row[col.key];
  if (v === null || v === undefined) return "";
  if (Array.isArray(v)) return v.length;
  return v;
}

async function exportToExcel(columns: ReportColumn[], rows: any[], title: string) {
  const headers = columns.map(c => c.label);
  const data = rows.map(row => columns.map(c => getPlainValue(c, row)));
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(title.substring(0, 31));
  ws.addRow(headers);
  data.forEach(row => ws.addRow(row));
  ws.columns = columns.map((c, i) => {
    const maxLen = Math.max(c.label.length, ...data.map(r => String(r[i] ?? "").length));
    return { width: Math.min(maxLen + 2, 40) };
  });
  const buf = await wb.xlsx.writeBuffer();
  saveAs(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), `${title.replace(/\s+/g, "_")}_${new Date().toISOString().slice(0, 10)}.xlsx`);
}

function exportToPDF(columns: ReportColumn[], rows: any[], title: string, summary?: any) {
  const doc = new jsPDF({ orientation: rows.length > 0 && columns.length > 8 ? "landscape" : "portrait", unit: "mm", format: "a4" });
  const pageW = doc.internal.pageSize.getWidth();

  doc.setFontSize(14);
  doc.text(title, pageW / 2, 15, { align: "center" });
  doc.setFontSize(8);
  doc.setTextColor(120);
  doc.text(`Generated: ${new Date().toLocaleString()} | Records: ${rows.length}`, pageW / 2, 21, { align: "center" });
  doc.setTextColor(0);

  let startY = 26;

  if (summary) {
    doc.setFontSize(9);
    const entries = Object.entries(summary).filter(([, v]) => typeof v !== "object");
    const objEntries = Object.entries(summary).filter(([, v]) => typeof v === "object" && v !== null);
    const summaryParts: string[] = [];
    entries.forEach(([k, v]) => summaryParts.push(`${k.replace(/_/g, " ")}: ${v}`));
    objEntries.forEach(([k, v]) => {
      if (typeof v === "object" && v !== null) {
        const inner = Object.entries(v as Record<string, any>).map(([sk, sv]) => `${sk}: ${sv}`).join(", ");
        summaryParts.push(`${k.replace(/_/g, " ")}: ${inner}`);
      }
    });
    const summaryText = summaryParts.join("  |  ");
    doc.text(summaryText, 14, startY);
    startY += 6;
  }

  const head = [columns.map(c => c.label)];
  const body = rows.map(row => columns.map(c => String(getPlainValue(c, row))));

  autoTable(doc, {
    head,
    body,
    startY,
    styles: { fontSize: 7, cellPadding: 1.5, overflow: "linebreak" },
    headStyles: { fillColor: [30, 30, 30], textColor: 255, fontSize: 7, fontStyle: "bold" },
    alternateRowStyles: { fillColor: [248, 248, 248] },
    margin: { top: 10, right: 10, bottom: 10, left: 10 },
    didDrawPage: (data: any) => {
      doc.setFontSize(7);
      doc.setTextColor(150);
      doc.text(`Page ${data.pageNumber}`, pageW - 14, doc.internal.pageSize.getHeight() - 6, { align: "right" });
      doc.text("MedCore HIMS", 14, doc.internal.pageSize.getHeight() - 6);
    },
  });

  doc.save(`${title.replace(/\s+/g, "_")}_${new Date().toISOString().slice(0, 10)}.pdf`);
}

function ReportFilterBar({ children, onRun, loading }: { children?: React.ReactNode; onRun: () => void; loading?: boolean }) {
  return (
    <div className="border rounded-lg p-4 bg-muted/20">
      <div className="flex flex-wrap items-end gap-3">
        {children}
        <Button size="sm" onClick={onRun} disabled={loading} className="h-9 px-4">
          {loading ? "Loading..." : "Generate Report"}
        </Button>
      </div>
    </div>
  );
}

function ReportTable({ columns, rows, emptyMsg }: { columns: { key: string; label: string; align?: string; render?: (v: any, row: any) => React.ReactNode }[]; rows: any[]; emptyMsg?: string }) {
  if (!rows || rows.length === 0) return <div className="text-center py-8 text-sm text-muted-foreground">{emptyMsg || "No data found. Adjust filters and try again."}</div>;
  return (
    <div className="border rounded-lg overflow-auto max-h-[600px]">
      <table className="w-full text-sm">
        <thead className="sticky top-0 bg-muted/80 backdrop-blur-sm z-10">
          <tr className="border-b">
            {columns.map((c, ci) => <th key={`${c.key}-${ci}`} className={`px-3 py-2.5 text-xs font-semibold text-muted-foreground uppercase tracking-wider whitespace-nowrap ${c.align === "right" ? "text-right" : "text-left"}`}>{c.label}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={row.id || i} className="border-b last:border-0 hover:bg-muted/30">
              {columns.map((c, ci) => <td key={`${c.key}-${ci}`} className={`px-3 py-2 whitespace-nowrap ${c.align === "right" ? "text-right" : ""}`}>{c.render ? c.render(row[c.key], row) : (row[c.key] ?? "-")}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SummaryCard({ label, value, color }: { label: string; value: string | number; color?: string }) {
  return (
    <div className="border rounded-lg p-3 bg-white">
      <p className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider">{label}</p>
      <p className={`text-lg font-bold mt-1 ${color || ""}`}>{value}</p>
    </div>
  );
}

function FilterField({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="flex flex-col gap-1"><Label className="text-xs font-medium">{label}</Label>{children}</div>;
}

function AssetsTab() {
  const qc = useQueryClient();
  const [view, setView] = useState<"list" | "create" | "detail" | "maintenance">("list");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [catFilter, setCatFilter] = useState("all");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detailTab, setDetailTab] = useState<"details" | "amc" | "maintenance" | "depreciation">("details");
  const [detail, setDetail] = useState<any>(null);
  const [showAmcForm, setShowAmcForm] = useState(false);
  const [showTicketForm, setShowTicketForm] = useState(false);
  const [showTransfer, setShowTransfer] = useState(false);

  const [form, setForm] = useState({
    name: "", category: "", make: "", model: "", serialNumber: "",
    purchaseDate: "", purchaseValue: "", warrantyExpiry: "",
    usefulLifeYears: "5", depreciationMethod: "SLM", depreciationRate: "",
    locationDescription: "", branchId: "",
  });
  const [amcForm, setAmcForm] = useState({ amcNumber: "", startDate: "", endDate: "", amcValue: "", coverage: "comprehensive", remarks: "" });
  const [ticketForm, setTicketForm] = useState({ maintenanceType: "breakdown", description: "", assignedToName: "", reportedBy: "admin" });
  const [transferForm, setTransferForm] = useState({ toBranchId: "", newLocation: "" });

  const { data: stats } = useFetch<any>(["asset-stats"], "/inventory/assets/stats");
  const { data: assets, refetch } = useFetch<any[]>(["assets", search, statusFilter, catFilter], `/inventory/assets?search=${search}&status=${statusFilter}&category=${catFilter}`);
  const { data: categories } = useFetch<string[]>(["asset-cats"], "/inventory/assets/categories");
  const { data: board, refetch: refetchBoard } = useFetch<any>(["asset-board"], "/inventory/asset-maintenance/board");
  const { data: amcDue } = useFetch<any[]>(["amc-due"], "/inventory/asset-amc/renewal-due?days=60");

  const loadDetail = async (id: number) => {
    const r = await authFetch(`${API}/inventory/assets/${id}`);
    if (r.ok) { const d = await r.json(); setDetail(d); setSelectedId(id); setView("detail"); setDetailTab("details"); }
  };

  const createAsset = async () => {
    const r = await authFetch(`${API}/inventory/assets`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...form, purchaseValue: parseFloat(form.purchaseValue) || 0,
        usefulLifeYears: parseInt(form.usefulLifeYears) || 5,
        depreciationRate: form.depreciationRate ? parseFloat(form.depreciationRate) : undefined,
        branchId: form.branchId ? parseInt(form.branchId) : null,
        createdBy: "admin",
      }),
    });
    if (!r.ok) { alert("Error creating asset"); return; }
    const d = await r.json();
    if (d.success) {
      alert(`Asset created: ${d.asset.asset_tag}`);
      refetch(); qc.invalidateQueries({ queryKey: ["asset-stats"] }); qc.invalidateQueries({ queryKey: ["asset-cats"] });
      setView("list"); setForm({ name: "", category: "", make: "", model: "", serialNumber: "", purchaseDate: "", purchaseValue: "", warrantyExpiry: "", usefulLifeYears: "5", depreciationMethod: "SLM", depreciationRate: "", locationDescription: "", branchId: "" });
    }
  };

  const createAmc = async () => {
    if (!selectedId) return;
    const r = await authFetch(`${API}/inventory/asset-amc`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ assetId: selectedId, ...amcForm, amcValue: parseFloat(amcForm.amcValue) || 0 }),
    });
    if (!r.ok) { alert("Error"); return; }
    setShowAmcForm(false); setAmcForm({ amcNumber: "", startDate: "", endDate: "", amcValue: "", coverage: "comprehensive", remarks: "" });
    loadDetail(selectedId);
  };

  const createTicket = async () => {
    if (!selectedId) return;
    const r = await authFetch(`${API}/inventory/asset-maintenance`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ assetId: selectedId, ...ticketForm }),
    });
    if (!r.ok) { alert("Error"); return; }
    setShowTicketForm(false); setTicketForm({ maintenanceType: "breakdown", description: "", assignedToName: "", reportedBy: "admin" });
    loadDetail(selectedId); refetch(); refetchBoard(); qc.invalidateQueries({ queryKey: ["asset-stats"] });
  };

  const updateTicketStatus = async (ticketId: number, status: string) => {
    const body: any = { status };
    if (status === "resolved") {
      const notes = prompt("Resolution notes:");
      const cost = prompt("Repair cost (0 if none):");
      body.resolutionNotes = notes || "";
      body.cost = parseFloat(cost || "0");
    }
    const r = await authFetch(`${API}/inventory/asset-maintenance/${ticketId}`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    if (!r.ok) { alert("Error"); return; }
    if (detail) loadDetail(selectedId!);
    refetchBoard(); refetch(); qc.invalidateQueries({ queryKey: ["asset-stats"] });
  };

  const transferAsset = async () => {
    if (!selectedId) return;
    const r = await authFetch(`${API}/inventory/assets/${selectedId}/transfer`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ toBranchId: transferForm.toBranchId ? parseInt(transferForm.toBranchId) : null, newLocation: transferForm.newLocation, transferredBy: "admin" }),
    });
    if (!r.ok) { alert("Error"); return; }
    setShowTransfer(false); setTransferForm({ toBranchId: "", newLocation: "" });
    loadDetail(selectedId); refetch();
  };

  const condemnAsset = async (id: number) => {
    const reason = prompt("Condemnation reason:");
    if (!reason) return;
    const r = await authFetch(`${API}/inventory/assets/${id}/condemn`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason, condemnedBy: "admin" }),
    });
    if (!r.ok) { alert("Error"); return; }
    loadDetail(id); refetch(); qc.invalidateQueries({ queryKey: ["asset-stats"] });
  };

  const disposeAsset = async (id: number) => {
    if (!confirm("Dispose this asset? This will write off the remaining book value.")) return;
    const r = await authFetch(`${API}/inventory/assets/${id}/dispose`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}),
    });
    if (!r.ok) { const d = await r.json().catch(() => ({})); alert(d.error || "Error"); return; }
    const d = await r.json();
    alert(`Disposed. Write-off value: ${fmtCurrency(d.writeOffValue)}`);
    loadDetail(id); refetch(); qc.invalidateQueries({ queryKey: ["asset-stats"] });
  };

  const generateDepreciation = async (id: number) => {
    const r = await authFetch(`${API}/inventory/assets/${id}/depreciation/generate`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}),
    });
    if (!r.ok) { alert("Error"); return; }
    const d = await r.json();
    alert(`Generated ${d.yearsGenerated} year depreciation schedule`);
    loadDetail(id);
  };

  const printQr = (asset: any) => {
    const doc = new jsPDF({ unit: "mm", format: [80, 50] });
    doc.setFontSize(8);
    doc.text(asset.asset_tag, 5, 8);
    doc.setFontSize(6);
    doc.text(asset.name, 5, 13);
    doc.text(`S/N: ${asset.serial_number || "N/A"}`, 5, 17);
    doc.text(`Make: ${asset.make || ""} ${asset.model || ""}`, 5, 21);
    doc.setFontSize(16);
    doc.text("QR", 55, 20);
    doc.setFontSize(5);
    doc.text(JSON.stringify({ tag: asset.asset_tag, id: asset.id }), 5, 28);
    doc.save(`QR_${asset.asset_tag}.pdf`);
  };

  const statusColor: Record<string, string> = { active: "bg-green-100 text-green-700", under_repair: "bg-amber-100 text-amber-700", condemned: "bg-red-100 text-red-700", disposed: "bg-gray-100 text-gray-500" };
  const maintTypeColor: Record<string, string> = { preventive: "bg-blue-100 text-blue-700", breakdown: "bg-red-100 text-red-700", calibration: "bg-violet-100 text-violet-700" };
  const maintStatusColor: Record<string, string> = { open: "bg-red-100 text-red-700", in_progress: "bg-amber-100 text-amber-700", resolved: "bg-green-100 text-green-700" };

  if (view === "create") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("list")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">Register New Asset</h2>
        </div>
        <div className="border rounded-lg p-4 space-y-4 max-w-3xl">
          <div className="grid grid-cols-2 gap-3">
            <div><Label className="text-xs">Asset Name *</Label><Input className="h-8 text-xs" value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} placeholder="e.g., Ventilator Model V500" /></div>
            <div><Label className="text-xs">Category</Label><Input className="h-8 text-xs" value={form.category} onChange={e => setForm(f => ({ ...f, category: e.target.value }))} placeholder="e.g., Medical Equipment" /></div>
            <div><Label className="text-xs">Make</Label><Input className="h-8 text-xs" value={form.make} onChange={e => setForm(f => ({ ...f, make: e.target.value }))} placeholder="e.g., Draeger" /></div>
            <div><Label className="text-xs">Model</Label><Input className="h-8 text-xs" value={form.model} onChange={e => setForm(f => ({ ...f, model: e.target.value }))} placeholder="e.g., Savina 300" /></div>
            <div><Label className="text-xs">Serial Number</Label><Input className="h-8 text-xs" value={form.serialNumber} onChange={e => setForm(f => ({ ...f, serialNumber: e.target.value }))} /></div>
            <div><Label className="text-xs">Purchase Date</Label><Input type="date" className="h-8 text-xs" value={form.purchaseDate} onChange={e => setForm(f => ({ ...f, purchaseDate: e.target.value }))} /></div>
            <div><Label className="text-xs">Purchase Value</Label><Input type="number" className="h-8 text-xs" value={form.purchaseValue} onChange={e => setForm(f => ({ ...f, purchaseValue: e.target.value }))} /></div>
            <div><Label className="text-xs">Warranty Expiry</Label><Input type="date" className="h-8 text-xs" value={form.warrantyExpiry} onChange={e => setForm(f => ({ ...f, warrantyExpiry: e.target.value }))} /></div>
            <div><Label className="text-xs">Useful Life (Years)</Label><Input type="number" className="h-8 text-xs" value={form.usefulLifeYears} onChange={e => setForm(f => ({ ...f, usefulLifeYears: e.target.value }))} /></div>
            <div>
              <Label className="text-xs">Depreciation Method</Label>
              <Select value={form.depreciationMethod} onValueChange={v => setForm(f => ({ ...f, depreciationMethod: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="SLM">Straight Line (SLM)</SelectItem>
                  <SelectItem value="WDV">Written Down Value (WDV)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="col-span-2"><Label className="text-xs">Location</Label><Input className="h-8 text-xs" value={form.locationDescription} onChange={e => setForm(f => ({ ...f, locationDescription: e.target.value }))} placeholder="e.g., ICU Bay 3" /></div>
          </div>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={() => setView("list")}>Cancel</Button>
            <Button size="sm" onClick={createAsset} disabled={!form.name}>Register Asset</Button>
          </div>
        </div>
      </div>
    );
  }

  if (view === "detail" && detail) {
    const a = detail;
    const detailTabs = [
      { value: "details", label: "Details", icon: <Eye className="h-3.5 w-3.5 mr-1" /> },
      { value: "amc", label: `AMC (${(a.amcs || []).length})`, icon: <FileCheck className="h-3.5 w-3.5 mr-1" /> },
      { value: "maintenance", label: `Maintenance (${(a.maintenance || []).length})`, icon: <Wrench className="h-3.5 w-3.5 mr-1" /> },
      { value: "depreciation", label: `Depreciation (${(a.depreciation || []).length})`, icon: <TrendingDown className="h-3.5 w-3.5 mr-1" /> },
    ];
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Button size="sm" variant="ghost" onClick={() => { setView("list"); setDetail(null); }}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-semibold">{a.name}</h2>
                <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${statusColor[a.status] || ""}`}>{a.status.replace(/_/g, " ")}</span>
              </div>
              <p className="text-xs text-muted-foreground">{a.asset_tag} | {a.make} {a.model} | S/N: {a.serial_number || "N/A"}</p>
            </div>
          </div>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => printQr(a)}><QrCode className="h-3.5 w-3.5 mr-1" />Print QR</Button>
            {a.status === "active" && <Button size="sm" variant="outline" onClick={() => setShowTransfer(true)}><ArrowLeftRight className="h-3.5 w-3.5 mr-1" />Transfer</Button>}
            {a.status === "active" && <Button size="sm" variant="outline" onClick={() => setShowTicketForm(true)}><Wrench className="h-3.5 w-3.5 mr-1" />Log Ticket</Button>}
            {a.status === "active" && <Button size="sm" variant="outline" className="text-red-600" onClick={() => condemnAsset(a.id)}>Condemn</Button>}
            {a.status === "condemned" && <Button size="sm" variant="outline" className="text-red-600" onClick={() => disposeAsset(a.id)}>Dispose</Button>}
          </div>
        </div>

        {showTransfer && (
          <div className="border rounded-lg p-4 bg-gray-50 space-y-3 max-w-md">
            <h3 className="text-sm font-semibold">Transfer Asset</h3>
            <div><Label className="text-xs">New Location</Label><Input className="h-8 text-xs" value={transferForm.newLocation} onChange={e => setTransferForm(f => ({ ...f, newLocation: e.target.value }))} /></div>
            <div className="flex gap-2"><Button size="sm" onClick={transferAsset}>Transfer</Button><Button size="sm" variant="outline" onClick={() => setShowTransfer(false)}>Cancel</Button></div>
          </div>
        )}

        {showTicketForm && (
          <div className="border rounded-lg p-4 bg-gray-50 space-y-3 max-w-lg">
            <h3 className="text-sm font-semibold">Log Maintenance Ticket</h3>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Type</Label>
                <Select value={ticketForm.maintenanceType} onValueChange={v => setTicketForm(f => ({ ...f, maintenanceType: v }))}>
                  <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="breakdown">Breakdown</SelectItem>
                    <SelectItem value="preventive">Preventive</SelectItem>
                    <SelectItem value="calibration">Calibration</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">Assigned To</Label><Input className="h-8 text-xs" value={ticketForm.assignedToName} onChange={e => setTicketForm(f => ({ ...f, assignedToName: e.target.value }))} /></div>
            </div>
            <div><Label className="text-xs">Description</Label><Textarea className="text-xs" rows={2} value={ticketForm.description} onChange={e => setTicketForm(f => ({ ...f, description: e.target.value }))} /></div>
            <div className="flex gap-2"><Button size="sm" onClick={createTicket}>Create Ticket</Button><Button size="sm" variant="outline" onClick={() => setShowTicketForm(false)}>Cancel</Button></div>
          </div>
        )}

        <div className="flex gap-1 border-b">
          {detailTabs.map(t => (
            <button key={t.value} onClick={() => setDetailTab(t.value as any)}
              className={`flex items-center px-3 py-2 text-xs font-medium border-b-2 transition-colors ${detailTab === t.value ? "border-black text-black" : "border-transparent text-muted-foreground hover:text-black"}`}>
              {t.icon}{t.label}
            </button>
          ))}
        </div>

        {detailTab === "details" && (
          <div className="grid grid-cols-2 gap-4">
            <div className="border rounded-lg p-4 space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Asset Information</h3>
              {[["Asset Tag", a.asset_tag], ["Category", a.category], ["Make / Model", `${a.make || ""} ${a.model || ""}`], ["Serial Number", a.serial_number], ["Location", a.location_description], ["Branch", a.branch_name || "N/A"]].map(([l, v]) => (
                <div key={l as string} className="flex justify-between text-xs"><span className="text-muted-foreground">{l}</span><span className="font-medium">{v || "--"}</span></div>
              ))}
            </div>
            <div className="border rounded-lg p-4 space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Financial</h3>
              {[
                ["Purchase Date", a.purchase_date ? new Date(a.purchase_date).toLocaleDateString() : "--"],
                ["Purchase Value", fmtCurrency(a.purchase_value)],
                ["Current Book Value", fmtCurrency(a.current_book_value)],
                ["Depreciation Method", a.depreciation_method],
                ["Depreciation Rate", `${parseFloat(a.depreciation_rate)}%`],
                ["Useful Life", `${a.useful_life_years} years`],
                ["Warranty Expiry", a.warranty_expiry ? new Date(a.warranty_expiry).toLocaleDateString() : "--"],
              ].map(([l, v]) => (
                <div key={l as string} className="flex justify-between text-xs"><span className="text-muted-foreground">{l}</span><span className="font-medium">{v || "--"}</span></div>
              ))}
            </div>
          </div>
        )}

        {detailTab === "amc" && (
          <div className="space-y-3">
            <div className="flex justify-end">
              {!showAmcForm && <Button size="sm" onClick={() => setShowAmcForm(true)}><Plus className="h-3.5 w-3.5 mr-1" />Add AMC</Button>}
            </div>
            {showAmcForm && (
              <div className="border rounded-lg p-4 bg-gray-50 space-y-3">
                <h3 className="text-sm font-semibold">New AMC Contract</h3>
                <div className="grid grid-cols-3 gap-3">
                  <div><Label className="text-xs">AMC Number</Label><Input className="h-8 text-xs" value={amcForm.amcNumber} onChange={e => setAmcForm(f => ({ ...f, amcNumber: e.target.value }))} /></div>
                  <div><Label className="text-xs">Start Date</Label><Input type="date" className="h-8 text-xs" value={amcForm.startDate} onChange={e => setAmcForm(f => ({ ...f, startDate: e.target.value }))} /></div>
                  <div><Label className="text-xs">End Date</Label><Input type="date" className="h-8 text-xs" value={amcForm.endDate} onChange={e => setAmcForm(f => ({ ...f, endDate: e.target.value }))} /></div>
                  <div><Label className="text-xs">Value</Label><Input type="number" className="h-8 text-xs" value={amcForm.amcValue} onChange={e => setAmcForm(f => ({ ...f, amcValue: e.target.value }))} /></div>
                  <div>
                    <Label className="text-xs">Coverage</Label>
                    <Select value={amcForm.coverage} onValueChange={v => setAmcForm(f => ({ ...f, coverage: v }))}>
                      <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="comprehensive">Comprehensive</SelectItem>
                        <SelectItem value="non_comprehensive">Non-Comprehensive</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="flex gap-2"><Button size="sm" onClick={createAmc}>Save AMC</Button><Button size="sm" variant="outline" onClick={() => setShowAmcForm(false)}>Cancel</Button></div>
              </div>
            )}
            {(a.amcs || []).length === 0 ? (
              <div className="text-center py-8 text-muted-foreground text-sm">No AMC contracts</div>
            ) : (
              <div className="space-y-2">
                {(a.amcs || []).map((am: any) => {
                  const daysLeft = am.end_date ? Math.ceil((new Date(am.end_date).getTime() - Date.now()) / 86400000) : 0;
                  const expiring = daysLeft <= 60 && daysLeft > 0;
                  const expired = daysLeft <= 0;
                  return (
                    <div key={am.id} className={`border rounded-lg p-3 ${expired ? "bg-red-50 border-red-200" : expiring ? "bg-amber-50 border-amber-200" : ""}`}>
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-3">
                          <span className="text-sm font-semibold">{am.amc_number || "N/A"}</span>
                          <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${am.status === "active" ? "bg-green-100 text-green-700" : am.status === "expired" ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-700"}`}>{am.status}</span>
                          <span className={`text-[10px] ${expired ? "text-red-600 font-semibold" : expiring ? "text-amber-600 font-semibold" : "text-muted-foreground"}`}>
                            {expired ? `Expired ${Math.abs(daysLeft)}d ago` : `${daysLeft}d remaining`}
                          </span>
                        </div>
                        <span className="text-sm font-medium">{fmtCurrency(am.amc_value)}</span>
                      </div>
                      <div className="flex gap-4 mt-1 text-xs text-muted-foreground">
                        <span>{am.coverage?.replace(/_/g, " ")}</span>
                        <span>{new Date(am.start_date).toLocaleDateString()} - {new Date(am.end_date).toLocaleDateString()}</span>
                        {am.vendor_name && <span>Vendor: {am.vendor_name}</span>}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {detailTab === "maintenance" && (
          <div className="space-y-3">
            {(a.maintenance || []).length === 0 ? (
              <div className="text-center py-8 text-muted-foreground text-sm">No maintenance records</div>
            ) : (
              <div className="space-y-2">
                {(a.maintenance || []).map((m: any) => (
                  <div key={m.id} className="border rounded-lg p-3">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${maintTypeColor[m.maintenance_type] || ""}`}>{m.maintenance_type}</span>
                        <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${maintStatusColor[m.status] || ""}`}>{m.status.replace(/_/g, " ")}</span>
                        <span className="text-xs">{m.description}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        {m.cost > 0 && <span className="text-xs font-medium">{fmtCurrency(m.cost)}</span>}
                        {m.status === "open" && <Button size="sm" variant="outline" className="h-6 text-[10px]" onClick={() => updateTicketStatus(m.id, "in_progress")}>Start</Button>}
                        {m.status === "in_progress" && <Button size="sm" variant="outline" className="h-6 text-[10px]" onClick={() => updateTicketStatus(m.id, "resolved")}>Resolve</Button>}
                      </div>
                    </div>
                    <div className="flex gap-4 mt-1 text-[10px] text-muted-foreground">
                      <span>Reported: {new Date(m.reported_at).toLocaleDateString()}</span>
                      {m.assigned_to_name && <span>Assigned: {m.assigned_to_name}</span>}
                      {m.resolved_at && <span>Resolved: {new Date(m.resolved_at).toLocaleDateString()}</span>}
                      {m.resolution_notes && <span>Notes: {m.resolution_notes}</span>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {detailTab === "depreciation" && (
          <div className="space-y-3">
            <div className="flex justify-end">
              <Button size="sm" onClick={() => generateDepreciation(a.id)}><Activity className="h-3.5 w-3.5 mr-1" />Generate Schedule</Button>
            </div>
            {(a.depreciation || []).length === 0 ? (
              <div className="text-center py-8 text-muted-foreground text-sm">No depreciation schedule. Click "Generate Schedule" to create one.</div>
            ) : (
              <div className="border rounded-lg overflow-hidden">
                <table className="w-full text-xs">
                  <thead className="bg-gray-50">
                    <tr>
                      <th className="text-left px-3 py-2 font-medium">Financial Year</th>
                      <th className="text-right px-3 py-2 font-medium">Opening Value</th>
                      <th className="text-right px-3 py-2 font-medium">Depreciation</th>
                      <th className="text-right px-3 py-2 font-medium">Closing Value</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {(a.depreciation || []).map((d: any) => (
                      <tr key={d.id} className="hover:bg-gray-50">
                        <td className="px-3 py-2 font-medium">{d.financial_year}</td>
                        <td className="px-3 py-2 text-right">{fmtCurrency(d.opening_value)}</td>
                        <td className="px-3 py-2 text-right text-red-600">{fmtCurrency(d.depreciation_amount)}</td>
                        <td className="px-3 py-2 text-right font-medium">{fmtCurrency(d.closing_value)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  if (view === "maintenance") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("list")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">Maintenance Board</h2>
        </div>
        <div className="grid grid-cols-3 gap-4">
          {[
            { title: "Open", items: board?.open || [], color: "border-red-300", bg: "bg-red-50" },
            { title: "In Progress", items: board?.inProgress || [], color: "border-amber-300", bg: "bg-amber-50" },
            { title: "Resolved (Recent)", items: board?.resolved || [], color: "border-green-300", bg: "bg-green-50" },
          ].map(col => (
            <div key={col.title} className={`border-2 ${col.color} rounded-lg`}>
              <div className={`${col.bg} px-3 py-2 border-b flex items-center justify-between`}>
                <span className="text-xs font-semibold">{col.title}</span>
                <span className="text-xs text-muted-foreground">{col.items.length}</span>
              </div>
              <div className="p-2 space-y-2 max-h-[500px] overflow-y-auto">
                {col.items.map((m: any) => (
                  <div key={m.id} className="border rounded p-2 bg-white text-xs space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-medium">{m.asset_name}</span>
                      <span className={`inline-block px-1.5 py-0.5 rounded text-[9px] font-medium ${maintTypeColor[m.maintenance_type] || ""}`}>{m.maintenance_type}</span>
                    </div>
                    <p className="text-muted-foreground text-[10px]">{m.description || "--"}</p>
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] text-muted-foreground">{m.asset_tag}</span>
                      {m.status === "open" && <Button size="sm" variant="outline" className="h-5 text-[9px] px-1.5" onClick={() => updateTicketStatus(m.id, "in_progress")}>Start</Button>}
                      {m.status === "in_progress" && <Button size="sm" variant="outline" className="h-5 text-[9px] px-1.5" onClick={() => updateTicketStatus(m.id, "resolved")}>Resolve</Button>}
                    </div>
                  </div>
                ))}
                {col.items.length === 0 && <p className="text-center text-muted-foreground text-[10px] py-4">No items</p>}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">Asset & Equipment Register</h2>
          <p className="text-xs text-muted-foreground">Track, maintain, and depreciate hospital assets and equipment</p>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => setView("maintenance")}><Wrench className="h-3.5 w-3.5 mr-1" />Maintenance Board</Button>
          <Button size="sm" onClick={() => setView("create")}><Plus className="h-3.5 w-3.5 mr-1" />Register Asset</Button>
        </div>
      </div>

      {stats && (
        <div className="grid grid-cols-4 gap-3">
          <StatCard label="Total Assets" value={stats.total} icon={<Monitor className="h-4 w-4 text-blue-500" />} />
          <StatCard label="Under Repair" value={stats.underRepair} icon={<Wrench className="h-4 w-4 text-amber-500" />} variant={stats.underRepair > 0 ? "warning" : ""} />
          <StatCard label="Open Tickets" value={stats.openTickets} icon={<AlertTriangle className="h-4 w-4 text-red-500" />} variant={stats.openTickets > 0 ? "danger" : ""} />
          <StatCard label="Total Book Value" value={fmtCurrency(stats.totalBookValue || 0)} icon={<IndianRupee className="h-4 w-4 text-green-600" />} />
        </div>
      )}

      {amcDue && amcDue.length > 0 && (
        <div className="border border-amber-300 rounded-lg p-3 bg-amber-50">
          <div className="flex items-center gap-2 mb-2">
            <Bell className="h-4 w-4 text-amber-600" />
            <span className="text-xs font-semibold text-amber-800">AMC Renewal Due ({amcDue.length} contracts expiring within 60 days)</span>
          </div>
          <div className="grid grid-cols-2 gap-1">
            {amcDue.slice(0, 6).map((am: any) => (
              <div key={am.id} className="flex items-center justify-between text-xs bg-white rounded px-2 py-1">
                <span>{am.asset_tag} - {am.asset_name}</span>
                <span className={`font-medium ${parseInt(am.days_until_expiry) <= 0 ? "text-red-600" : "text-amber-600"}`}>
                  {parseInt(am.days_until_expiry) <= 0 ? `Expired ${Math.abs(parseInt(am.days_until_expiry))}d ago` : `${am.days_until_expiry}d left`}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="flex items-center gap-3">
        <div className="flex-1 relative">
          <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <Input placeholder="Search assets by name, tag, serial number..." className="pl-8 h-9 text-xs" value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-36 h-9 text-xs"><SelectValue placeholder="Status" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Status</SelectItem>
            <SelectItem value="active">Active</SelectItem>
            <SelectItem value="under_repair">Under Repair</SelectItem>
            <SelectItem value="condemned">Condemned</SelectItem>
            <SelectItem value="disposed">Disposed</SelectItem>
          </SelectContent>
        </Select>
        <Select value={catFilter} onValueChange={setCatFilter}>
          <SelectTrigger className="w-40 h-9 text-xs"><SelectValue placeholder="Category" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Categories</SelectItem>
            {(categories || []).map(c => <SelectItem key={c} value={c}>{c}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <div className="overflow-x-auto max-h-[500px] overflow-y-auto">
          <table className="w-full text-xs">
            <thead className="bg-gray-50 sticky top-0">
              <tr>
                <th className="text-left px-3 py-2 font-medium">Asset Tag</th>
                <th className="text-left px-3 py-2 font-medium">Name</th>
                <th className="text-left px-3 py-2 font-medium">Category</th>
                <th className="text-left px-3 py-2 font-medium">Make / Model</th>
                <th className="text-left px-3 py-2 font-medium">Location</th>
                <th className="text-right px-3 py-2 font-medium">Book Value</th>
                <th className="text-center px-3 py-2 font-medium">Status</th>
                <th className="text-center px-3 py-2 font-medium">AMC</th>
                <th className="text-center px-3 py-2 font-medium">Tickets</th>
                <th className="px-3 py-2"></th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {(assets || []).map((a: any) => (
                <tr key={a.id} className="hover:bg-gray-50 cursor-pointer" onClick={() => loadDetail(a.id)}>
                  <td className="px-3 py-2 font-mono font-medium">{a.asset_tag}</td>
                  <td className="px-3 py-2">{a.name}</td>
                  <td className="px-3 py-2">{a.category || "--"}</td>
                  <td className="px-3 py-2">{a.make} {a.model}</td>
                  <td className="px-3 py-2 text-muted-foreground">{a.location_description || "--"}</td>
                  <td className="px-3 py-2 text-right font-medium">{fmtCurrency(a.current_book_value)}</td>
                  <td className="px-3 py-2 text-center">
                    <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${statusColor[a.status] || ""}`}>{a.status.replace(/_/g, " ")}</span>
                  </td>
                  <td className="px-3 py-2 text-center">
                    {a.active_amc_count > 0 ? <span className="inline-block px-2 py-0.5 rounded text-[10px] font-medium bg-green-100 text-green-700">{a.active_amc_count}</span> : <span className="text-muted-foreground">--</span>}
                  </td>
                  <td className="px-3 py-2 text-center">
                    {a.open_tickets > 0 ? <span className="inline-block px-2 py-0.5 rounded text-[10px] font-medium bg-red-100 text-red-700">{a.open_tickets}</span> : <span className="text-muted-foreground">--</span>}
                  </td>
                  <td className="px-3 py-2" onClick={e => e.stopPropagation()}>
                    <Button size="sm" variant="ghost" className="h-6 text-[10px]" onClick={() => printQr(a)}>
                      <QrCode className="h-3 w-3" />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function ForecastingTab() {
  const qc = useQueryClient();
  const [subTab, setSubTab] = useState<"dashboard" | "par" | "deadstock" | "autoindents">("dashboard");
  const [projDays, setProjDays] = useState(30);
  const [parSearch, setParSearch] = useState("");
  const [deadDays, setDeadDays] = useState(90);
  const [selectedItem, setSelectedItem] = useState<any>(null);
  const [editingPar, setEditingPar] = useState<any>(null);
  const [parForm, setParForm] = useState({ minLevel: "", maxLevel: "", reorderLevel: "", reorderQty: "", leadTimeDays: "7" });
  const [seasonalForm, setSeasonalForm] = useState<Record<string, string>>({});

  const { data: stats } = useFetch<any>(["forecast-stats"], "/inventory/forecasting/dashboard-stats");
  const { data: projections } = useFetch<any[]>(["forecast-proj", projDays], `/inventory/forecasting/projections?days=${projDays}`);
  const { data: parLevels, refetch: refetchPar } = useFetch<any[]>(["par-levels", parSearch], `/inventory/par-levels?search=${parSearch}`);
  const { data: parRecs } = useFetch<any[]>(["par-recs"], "/inventory/par-levels/recommendations");
  const { data: deadStock, refetch: refetchDead } = useFetch<any[]>(["dead-stock", deadDays], `/inventory/dead-stock?status=active&minDays=${deadDays}`);
  const { data: autoIndents, refetch: refetchIndents } = useFetch<any[]>(["auto-indents"], "/inventory/auto-indents?status=all");

  const loadTrends = async (itemId: number) => {
    const r = await authFetch(`${API}/inventory/forecasting/trends/${itemId}`);
    if (r.ok) {
      const data = await r.json();
      setSelectedItem({ itemId, trends: data });
    }
  };

  const computeConsumption = async () => {
    const r = await authFetch(`${API}/inventory/consumption-history/compute`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) });
    if (!r.ok) { alert("Error computing"); return; }
    const d = await r.json();
    alert(`Computed ${d.recordsComputed} records for ${d.period}`);
    qc.invalidateQueries({ queryKey: ["forecast-stats"] });
    qc.invalidateQueries({ queryKey: ["forecast-proj"] });
    qc.invalidateQueries({ queryKey: ["par-recs"] });
    qc.invalidateQueries({ queryKey: ["par-levels"] });
  };

  const autoRevisePar = async () => {
    const r = await authFetch(`${API}/inventory/par-levels/auto-revise`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) });
    if (!r.ok) { alert("Error"); return; }
    const d = await r.json();
    alert(`Revised PAR levels for ${d.itemsRevised} items`);
    refetchPar();
    qc.invalidateQueries({ queryKey: ["par-recs"] });
  };

  const savePar = async () => {
    if (!editingPar) return;
    const seasonals: Record<string, number> = {};
    for (const [k, v] of Object.entries(seasonalForm)) {
      if (v && parseFloat(v) !== 1) seasonals[k] = parseFloat(v);
    }
    const r = await authFetch(`${API}/inventory/par-levels/${editingPar.item_id}`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        branchId: editingPar.branch_id || null,
        minLevel: parseFloat(parForm.minLevel) || 0,
        maxLevel: parseFloat(parForm.maxLevel) || 0,
        reorderLevel: parseFloat(parForm.reorderLevel) || 0,
        reorderQty: parseFloat(parForm.reorderQty) || 0,
        leadTimeDays: parseInt(parForm.leadTimeDays) || 7,
        seasonalMultipliers: Object.keys(seasonals).length > 0 ? seasonals : undefined,
      }),
    });
    if (!r.ok) { alert("Error saving"); return; }
    setEditingPar(null);
    refetchPar();
  };

  const generateIndents = async () => {
    const r = await authFetch(`${API}/inventory/auto-indents/generate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) });
    if (!r.ok) { alert("Error"); return; }
    const d = await r.json();
    alert(`Generated ${d.indentsCreated} indent(s) with ${d.totalItems} items`);
    refetchIndents();
    qc.invalidateQueries({ queryKey: ["forecast-stats"] });
  };

  const detectDeadStock = async () => {
    const r = await authFetch(`${API}/inventory/dead-stock/detect`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ threshold: deadDays }) });
    if (!r.ok) { alert("Error"); return; }
    const d = await r.json();
    alert(`Flagged ${d.itemsFlagged} items with ${d.threshold}+ days no movement`);
    refetchDead();
    qc.invalidateQueries({ queryKey: ["forecast-stats"] });
  };

  const submitIndent = async (id: number) => {
    const r = await authFetch(`${API}/inventory/auto-indents/${id}/submit`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ submittedBy: "admin" }) });
    if (!r.ok) { const d = await r.json().catch(() => ({})); alert(d.error || "Error"); return; }
    refetchIndents();
  };

  const approveIndent = async (id: number) => {
    const r = await authFetch(`${API}/inventory/auto-indents/${id}/approve`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ approvedBy: "admin" }) });
    if (!r.ok) { const d = await r.json().catch(() => ({})); alert(d.error || "Error"); return; }
    refetchIndents();
  };

  const deleteIndent = async (id: number) => {
    if (!confirm("Delete this draft indent?")) return;
    const r = await authFetch(`${API}/inventory/auto-indents/${id}`, { method: "DELETE" });
    if (!r.ok) { const d = await r.json().catch(() => ({})); alert(d.error || "Error"); return; }
    refetchIndents();
  };

  const resolveDeadStock = async (id: number) => {
    const r = await authFetch(`${API}/inventory/dead-stock/${id}/resolve`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ resolvedBy: "admin" }) });
    if (!r.ok) { alert("Error"); return; }
    refetchDead();
    qc.invalidateQueries({ queryKey: ["forecast-stats"] });
  };

  const openParEdit = (item: any) => {
    setEditingPar(item);
    setParForm({
      minLevel: String(parseFloat(item.min_level || "0")),
      maxLevel: String(parseFloat(item.max_level || "0")),
      reorderLevel: String(parseFloat(item.reorder_level || "0")),
      reorderQty: String(parseFloat(item.reorder_qty || "0")),
      leadTimeDays: String(parseInt(item.lead_time_days || "7")),
    });
    const sm = item.seasonal_multipliers || {};
    const sf: Record<string, string> = {};
    for (let i = 1; i <= 12; i++) sf[String(i)] = String(sm[String(i)] || "1");
    setSeasonalForm(sf);
  };

  const monthNames = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  const stockStatusColor: Record<string, string> = { critical: "bg-red-100 text-red-700", low: "bg-amber-100 text-amber-700", adequate: "bg-green-100 text-green-700", surplus: "bg-blue-100 text-blue-700" };
  const indentStatusColor: Record<string, string> = { draft: "bg-gray-100 text-gray-600", submitted: "bg-blue-100 text-blue-700", approved: "bg-green-100 text-green-700", converted_to_po: "bg-violet-100 text-violet-700" };

  const subTabs = [
    { value: "dashboard", label: "Forecast Dashboard", icon: <Activity className="h-3.5 w-3.5 mr-1" /> },
    { value: "par", label: "PAR Levels", icon: <TrendingUp className="h-3.5 w-3.5 mr-1" /> },
    { value: "deadstock", label: "Dead Stock", icon: <AlertTriangle className="h-3.5 w-3.5 mr-1" /> },
    { value: "autoindents", label: "Auto-Indents", icon: <FileCheck className="h-3.5 w-3.5 mr-1" /> },
  ];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">Demand Forecasting & Auto-Indent</h2>
          <p className="text-xs text-muted-foreground">Consumption analysis, PAR level management, dead stock detection, and automated reordering</p>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={computeConsumption}><Activity className="h-3.5 w-3.5 mr-1" />Compute Consumption</Button>
        </div>
      </div>

      {stats && (
        <div className="grid grid-cols-4 gap-3">
          <StatCard label="Below Reorder" value={stats.belowReorderCount} icon={<AlertTriangle className="h-4 w-4 text-amber-500" />} variant={stats.belowReorderCount > 0 ? "warning" : ""} />
          <StatCard label="Draft Indents" value={stats.draftIndentCount} icon={<FileText className="h-4 w-4 text-blue-500" />} />
          <StatCard label="Dead Stock Items" value={stats.deadStockCount} icon={<ShieldAlert className="h-4 w-4 text-red-500" />} variant={stats.deadStockCount > 0 ? "danger" : ""} />
          <StatCard label="Dead Stock Value" value={fmtCurrency(stats.deadStockValue || 0)} icon={<IndianRupee className="h-4 w-4 text-red-500" />} variant={stats.deadStockValue > 0 ? "danger" : ""} />
        </div>
      )}

      <div className="flex gap-1 border-b">
        {subTabs.map(t => (
          <button key={t.value} onClick={() => setSubTab(t.value as any)}
            className={`flex items-center px-3 py-2 text-xs font-medium border-b-2 transition-colors ${subTab === t.value ? "border-black text-black" : "border-transparent text-muted-foreground hover:text-black"}`}>
            {t.icon}{t.label}
          </button>
        ))}
      </div>

      {subTab === "dashboard" && (
        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <span className="text-sm font-medium">Projection Period:</span>
            {[30, 60, 90].map(d => (
              <Button key={d} size="sm" variant={projDays === d ? "default" : "outline"} onClick={() => setProjDays(d)}>{d} Days</Button>
            ))}
          </div>

          {selectedItem && (
            <div className="border rounded-lg p-4 bg-gray-50">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-semibold">Consumption Trend - Item #{selectedItem.itemId}</h3>
                <Button size="sm" variant="ghost" onClick={() => setSelectedItem(null)}><X className="h-3.5 w-3.5" /></Button>
              </div>
              <div className="h-48">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={selectedItem.trends.map((t: any) => ({ name: `${monthNames[(t.period_month || 1) - 1]} ${t.period_year}`, qty: parseFloat(t.total_issued_qty), adc: parseFloat(t.avg_daily_consumption) }))}>
                    <XAxis dataKey="name" tick={{ fontSize: 10 }} />
                    <YAxis tick={{ fontSize: 10 }} />
                    <Tooltip />
                    <Area type="monotone" dataKey="qty" stroke="#2563eb" fill="#2563eb" fillOpacity={0.1} name="Issued Qty" />
                    <Line type="monotone" dataKey="adc" stroke="#dc2626" name="Avg Daily" yAxisId={0} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}

          <div className="border rounded-lg overflow-hidden">
            <div className="bg-gray-50 px-4 py-2 border-b flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wide">Projected Consumption ({projDays} Days)</span>
              <span className="text-xs text-muted-foreground">{projections?.length || 0} items with consumption data</span>
            </div>
            <div className="overflow-x-auto max-h-[500px] overflow-y-auto">
              <table className="w-full text-xs">
                <thead className="bg-gray-50 sticky top-0">
                  <tr>
                    <th className="text-left px-3 py-2 font-medium">Code</th>
                    <th className="text-left px-3 py-2 font-medium">Item</th>
                    <th className="text-right px-3 py-2 font-medium">ADC</th>
                    <th className="text-right px-3 py-2 font-medium">Current Stock</th>
                    <th className="text-right px-3 py-2 font-medium">Days of Stock</th>
                    <th className="text-right px-3 py-2 font-medium">Proj. Consumption</th>
                    <th className="text-right px-3 py-2 font-medium">Reorder Lvl</th>
                    <th className="text-right px-3 py-2 font-medium">Rec. Purchase</th>
                    <th className="text-right px-3 py-2 font-medium">Est. Value</th>
                    <th className="text-center px-3 py-2 font-medium">Status</th>
                    <th className="px-3 py-2"></th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {(projections || []).map((p: any) => (
                    <tr key={p.item_id} className={`hover:bg-gray-50 ${p.stock_status === "critical" ? "bg-red-50/50" : ""}`}>
                      <td className="px-3 py-2 font-mono">{p.item_code}</td>
                      <td className="px-3 py-2">{p.item_name}</td>
                      <td className="px-3 py-2 text-right">{parseFloat(p.adjusted_daily_consumption).toFixed(2)}</td>
                      <td className="px-3 py-2 text-right">{parseFloat(p.current_stock).toFixed(0)}</td>
                      <td className="px-3 py-2 text-right font-medium">{p.days_of_stock}</td>
                      <td className="px-3 py-2 text-right">{parseFloat(p.projected_consumption).toFixed(0)}</td>
                      <td className="px-3 py-2 text-right">{parseFloat(p.reorder_level || 0).toFixed(0)}</td>
                      <td className="px-3 py-2 text-right font-medium">{parseFloat(p.recommended_purchase_qty).toFixed(0)}</td>
                      <td className="px-3 py-2 text-right">{fmtCurrency(p.estimated_purchase_value)}</td>
                      <td className="px-3 py-2 text-center">
                        <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${stockStatusColor[p.stock_status] || ""}`}>{p.stock_status}</span>
                      </td>
                      <td className="px-3 py-2">
                        <Button size="sm" variant="ghost" className="h-6 text-[10px]" onClick={() => loadTrends(p.item_id)}>
                          <Eye className="h-3 w-3 mr-0.5" />Trend
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {subTab === "par" && (
        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <div className="flex-1 relative">
              <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
              <Input placeholder="Search items..." className="pl-8 h-9 text-xs" value={parSearch} onChange={e => setParSearch(e.target.value)} />
            </div>
            <Button size="sm" variant="outline" onClick={autoRevisePar}>
              <Activity className="h-3.5 w-3.5 mr-1" />Auto-Revise PAR
            </Button>
          </div>

          {parRecs && parRecs.length > 0 && (
            <div className="border border-amber-300 rounded-lg p-3 bg-amber-50">
              <div className="flex items-center gap-2 mb-2">
                <AlertTriangle className="h-4 w-4 text-amber-600" />
                <span className="text-xs font-semibold text-amber-800">PAR Level Review Needed ({parRecs.length} items differ by &gt;20%)</span>
              </div>
              <div className="grid grid-cols-1 gap-1 max-h-40 overflow-y-auto">
                {parRecs.slice(0, 10).map((r: any) => (
                  <div key={r.id} className="flex items-center justify-between text-xs bg-white rounded px-2 py-1">
                    <span><span className="font-mono">{r.item_code}</span> {r.item_name}</span>
                    <span>Current: <span className="font-semibold">{parseFloat(r.reorder_level).toFixed(0)}</span> | Recommended: <span className="font-semibold text-green-700">{r.recommended_reorder}</span> ({r.diff_pct}% diff)</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {editingPar && (
            <div className="border rounded-lg p-4 bg-gray-50 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold">Edit PAR Levels: {editingPar.item_code} - {editingPar.item_name}</h3>
                <Button size="sm" variant="ghost" onClick={() => setEditingPar(null)}><X className="h-3.5 w-3.5" /></Button>
              </div>
              <div className="grid grid-cols-5 gap-3">
                <div><Label className="text-[10px]">Min Level</Label><Input className="h-8 text-xs" value={parForm.minLevel} onChange={e => setParForm(f => ({ ...f, minLevel: e.target.value }))} /></div>
                <div><Label className="text-[10px]">Max Level</Label><Input className="h-8 text-xs" value={parForm.maxLevel} onChange={e => setParForm(f => ({ ...f, maxLevel: e.target.value }))} /></div>
                <div><Label className="text-[10px]">Reorder Level</Label><Input className="h-8 text-xs" value={parForm.reorderLevel} onChange={e => setParForm(f => ({ ...f, reorderLevel: e.target.value }))} /></div>
                <div><Label className="text-[10px]">Reorder Qty</Label><Input className="h-8 text-xs" value={parForm.reorderQty} onChange={e => setParForm(f => ({ ...f, reorderQty: e.target.value }))} /></div>
                <div><Label className="text-[10px]">Lead Time (days)</Label><Input className="h-8 text-xs" value={parForm.leadTimeDays} onChange={e => setParForm(f => ({ ...f, leadTimeDays: e.target.value }))} /></div>
              </div>
              <div>
                <Label className="text-[10px] mb-1 block">Seasonal Multipliers (per month, 1.0 = normal)</Label>
                <div className="grid grid-cols-12 gap-1">
                  {monthNames.map((m, i) => (
                    <div key={i} className="text-center">
                      <span className="text-[9px] text-muted-foreground block">{m}</span>
                      <Input className="h-6 text-[10px] text-center px-0.5" value={seasonalForm[String(i + 1)] || "1"} onChange={e => setSeasonalForm(f => ({ ...f, [String(i + 1)]: e.target.value }))} />
                    </div>
                  ))}
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="outline" onClick={() => setEditingPar(null)}>Cancel</Button>
                <Button size="sm" onClick={savePar}>Save PAR Levels</Button>
              </div>
            </div>
          )}

          <div className="border rounded-lg overflow-hidden">
            <div className="overflow-x-auto max-h-[450px] overflow-y-auto">
              <table className="w-full text-xs">
                <thead className="bg-gray-50 sticky top-0">
                  <tr>
                    <th className="text-left px-3 py-2 font-medium">Code</th>
                    <th className="text-left px-3 py-2 font-medium">Item</th>
                    <th className="text-right px-3 py-2 font-medium">Current Stock</th>
                    <th className="text-right px-3 py-2 font-medium">Min</th>
                    <th className="text-right px-3 py-2 font-medium">Reorder</th>
                    <th className="text-right px-3 py-2 font-medium">Max</th>
                    <th className="text-right px-3 py-2 font-medium">Reorder Qty</th>
                    <th className="text-right px-3 py-2 font-medium">Lead Time</th>
                    <th className="text-center px-3 py-2 font-medium">Basis</th>
                    <th className="px-3 py-2"></th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {(parLevels || []).map((p: any) => {
                    const stock = parseFloat(p.current_stock);
                    const reorder = parseFloat(p.reorder_level);
                    const min = parseFloat(p.min_level);
                    const belowReorder = reorder > 0 && stock < reorder;
                    const belowMin = min > 0 && stock < min;
                    return (
                      <tr key={p.id} className={`hover:bg-gray-50 ${belowMin ? "bg-red-50/50" : belowReorder ? "bg-amber-50/50" : ""}`}>
                        <td className="px-3 py-2 font-mono">{p.item_code}</td>
                        <td className="px-3 py-2">{p.item_name}</td>
                        <td className={`px-3 py-2 text-right font-medium ${belowMin ? "text-red-600" : belowReorder ? "text-amber-600" : ""}`}>{stock.toFixed(0)}</td>
                        <td className="px-3 py-2 text-right">{parseFloat(p.min_level).toFixed(0)}</td>
                        <td className="px-3 py-2 text-right">{reorder.toFixed(0)}</td>
                        <td className="px-3 py-2 text-right">{parseFloat(p.max_level).toFixed(0)}</td>
                        <td className="px-3 py-2 text-right">{parseFloat(p.reorder_qty).toFixed(0)}</td>
                        <td className="px-3 py-2 text-right">{p.lead_time_days}d</td>
                        <td className="px-3 py-2 text-center">
                          <span className={`inline-block px-2 py-0.5 rounded text-[10px] ${p.revision_basis === "system" ? "bg-blue-100 text-blue-700" : "bg-gray-100 text-gray-600"}`}>{p.revision_basis}</span>
                        </td>
                        <td className="px-3 py-2">
                          <Button size="sm" variant="ghost" className="h-6 text-[10px]" onClick={() => openParEdit(p)}>Edit</Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {subTab === "deadstock" && (
        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <span className="text-sm font-medium">Threshold:</span>
            {[60, 90, 120].map(d => (
              <Button key={d} size="sm" variant={deadDays === d ? "default" : "outline"} onClick={() => setDeadDays(d)}>{d} Days</Button>
            ))}
            <Button size="sm" variant="outline" onClick={detectDeadStock}>
              <Search className="h-3.5 w-3.5 mr-1" />Detect Dead Stock
            </Button>
          </div>

          {deadStock && deadStock.length > 0 ? (
            <div className="border rounded-lg overflow-hidden">
              <div className="bg-red-50 px-4 py-2 border-b flex items-center justify-between">
                <span className="text-xs font-semibold text-red-800">{deadStock.length} Dead Stock Items</span>
                <span className="text-xs text-red-600">Total Value at Risk: {fmtCurrency(deadStock.reduce((s: number, d: any) => s + parseFloat(d.current_value || "0"), 0))}</span>
              </div>
              <div className="overflow-x-auto max-h-[450px] overflow-y-auto">
                <table className="w-full text-xs">
                  <thead className="bg-gray-50 sticky top-0">
                    <tr>
                      <th className="text-left px-3 py-2 font-medium">Code</th>
                      <th className="text-left px-3 py-2 font-medium">Item</th>
                      <th className="text-left px-3 py-2 font-medium">Type</th>
                      <th className="text-right px-3 py-2 font-medium">Qty</th>
                      <th className="text-right px-3 py-2 font-medium">Value</th>
                      <th className="text-right px-3 py-2 font-medium">Days Idle</th>
                      <th className="text-left px-3 py-2 font-medium">Last Movement</th>
                      <th className="px-3 py-2"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {deadStock.map((d: any) => (
                      <tr key={d.id} className="hover:bg-gray-50">
                        <td className="px-3 py-2 font-mono">{d.item_code}</td>
                        <td className="px-3 py-2">{d.item_name}</td>
                        <td className="px-3 py-2">{d.item_type}</td>
                        <td className="px-3 py-2 text-right">{parseFloat(d.current_qty).toFixed(0)}</td>
                        <td className="px-3 py-2 text-right font-medium text-red-600">{fmtCurrency(d.current_value)}</td>
                        <td className="px-3 py-2 text-right">
                          <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${d.days_no_movement >= 120 ? "bg-red-100 text-red-700" : d.days_no_movement >= 90 ? "bg-amber-100 text-amber-700" : "bg-yellow-100 text-yellow-700"}`}>
                            {d.days_no_movement}d
                          </span>
                        </td>
                        <td className="px-3 py-2">{d.last_movement_date ? new Date(d.last_movement_date).toLocaleDateString() : "--"}</td>
                        <td className="px-3 py-2">
                          <Button size="sm" variant="ghost" className="h-6 text-[10px]" onClick={() => resolveDeadStock(d.id)}>
                            <CheckCircle className="h-3 w-3 mr-0.5" />Resolve
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <div className="text-center py-12 text-muted-foreground border rounded-lg">
              <ShieldAlert className="h-8 w-8 mx-auto mb-2 opacity-30" />
              <p className="text-sm">No dead stock items found at {deadDays}-day threshold</p>
              <p className="text-xs mt-1">Click "Detect Dead Stock" to scan for items with no movement</p>
            </div>
          )}
        </div>
      )}

      {subTab === "autoindents" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium">Auto-Generated Indents</span>
            <Button size="sm" onClick={generateIndents}><Plus className="h-3.5 w-3.5 mr-1" />Generate Indents</Button>
          </div>

          {(autoIndents || []).length === 0 ? (
            <div className="text-center py-12 text-muted-foreground border rounded-lg">
              <FileCheck className="h-8 w-8 mx-auto mb-2 opacity-30" />
              <p className="text-sm">No auto-indents generated yet</p>
              <p className="text-xs mt-1">Click "Generate Indents" to create draft indents for items below reorder level</p>
            </div>
          ) : (
            <div className="space-y-3">
              {(autoIndents || []).map((ai: any) => {
                const items = typeof ai.items === "string" ? JSON.parse(ai.items) : (ai.items || []);
                const totalValue = items.reduce((s: number, it: any) => s + (it.estimatedValue || 0), 0);
                return (
                  <div key={ai.id} className="border rounded-lg overflow-hidden">
                    <div className="bg-gray-50 px-4 py-3 flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <span className="text-sm font-semibold">Auto-Indent #{ai.id}</span>
                        <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${indentStatusColor[ai.status] || ""}`}>{ai.status.replace(/_/g, " ")}</span>
                        {ai.branch_name && <span className="text-xs text-muted-foreground">{ai.branch_name}</span>}
                        <span className="text-xs text-muted-foreground">{new Date(ai.generated_at).toLocaleDateString()}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-medium">{items.length} items | {fmtCurrency(totalValue)}</span>
                        {ai.status === "draft" && (
                          <>
                            <Button size="sm" variant="outline" className="h-7 text-[10px]" onClick={() => submitIndent(ai.id)}>Submit</Button>
                            <Button size="sm" variant="ghost" className="h-7 text-[10px] text-red-600" onClick={() => deleteIndent(ai.id)}>
                              <Trash2 className="h-3 w-3" />
                            </Button>
                          </>
                        )}
                        {ai.status === "submitted" && (
                          <Button size="sm" className="h-7 text-[10px]" onClick={() => approveIndent(ai.id)}>Approve</Button>
                        )}
                      </div>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead className="bg-gray-50/50">
                          <tr>
                            <th className="text-left px-3 py-1.5 font-medium">Code</th>
                            <th className="text-left px-3 py-1.5 font-medium">Item</th>
                            <th className="text-right px-3 py-1.5 font-medium">Current Stock</th>
                            <th className="text-right px-3 py-1.5 font-medium">Reorder Level</th>
                            <th className="text-right px-3 py-1.5 font-medium">Max Level</th>
                            <th className="text-right px-3 py-1.5 font-medium">Order Qty</th>
                            <th className="text-right px-3 py-1.5 font-medium">Unit Cost</th>
                            <th className="text-right px-3 py-1.5 font-medium">Est. Value</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y">
                          {items.map((it: any, idx: number) => (
                            <tr key={idx} className="hover:bg-gray-50">
                              <td className="px-3 py-1.5 font-mono">{it.itemCode}</td>
                              <td className="px-3 py-1.5">{it.itemName}</td>
                              <td className="px-3 py-1.5 text-right text-red-600 font-medium">{it.currentStock?.toFixed(0)}</td>
                              <td className="px-3 py-1.5 text-right">{it.reorderLevel?.toFixed(0)}</td>
                              <td className="px-3 py-1.5 text-right">{it.maxLevel?.toFixed(0)}</td>
                              <td className="px-3 py-1.5 text-right font-medium">{it.orderQty?.toFixed(0)}</td>
                              <td className="px-3 py-1.5 text-right">{fmtCurrency(it.unitCost || 0)}</td>
                              <td className="px-3 py-1.5 text-right">{fmtCurrency(it.estimatedValue || 0)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function StockCountTab() {
  const [view, setView] = useState<"list" | "create" | "detail" | "count-entry">("list");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<any>(null);
  const { data: counts = [] } = useFetch<any[]>(["stock-counts"], "/inventory/stock-counts");
  const { data: allItems = [] } = useFetch<any[]>(["inv-items-all"], "/inventory/items");
  const { data: allBranches = [] } = useFetch<any[]>(["branches"], "/admin/branches");
  const qc = useQueryClient();

  const [form, setForm] = useState<any>({ countType: "full", abcClass: "all", scheduledDate: "", title: "", remarks: "", branchId: "" });
  const [spotItemIds, setSpotItemIds] = useState<number[]>([]);
  const [spotSearch, setSpotSearch] = useState("");
  const [countEntries, setCountEntries] = useState<Record<number, { qty: string; remarks: string }>>({});
  const [barcodeSearch, setBarcodeSearch] = useState("");
  const [varianceFilter, setVarianceFilter] = useState<"all" | "variance" | "high">("all");
  const [showSystemQty, setShowSystemQty] = useState(false);

  const filteredSpotItems = allItems.filter((it: any) =>
    (it.name?.toLowerCase().includes(spotSearch.toLowerCase()) || it.itemCode?.toLowerCase().includes(spotSearch.toLowerCase())) &&
    !spotItemIds.includes(it.id)
  ).slice(0, 8);

  const loadDetail = async (id: number) => {
    try {
      const r = await authFetch(`${API}/inventory/stock-counts/${id}`);
      if (!r.ok) { alert("Failed to load"); return; }
      const d = await r.json();
      setDetail(d); setSelectedId(id);
    } catch { alert("Error loading count"); }
  };

  const createCount = async () => {
    if (!form.scheduledDate) { alert("Scheduled date required"); return; }
    try {
      const r = await authFetch(`${API}/inventory/stock-counts`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, branchId: form.branchId ? parseInt(form.branchId) : undefined, spotItemIds: form.countType === "spot" ? spotItemIds : undefined, createdBy: "admin" }) });
      const d = await r.json();
      if (d.success) { alert("Stock count scheduled"); qc.invalidateQueries({ queryKey: ["stock-counts"] }); setView("list"); setForm({ countType: "full", abcClass: "all", scheduledDate: "", title: "", remarks: "", branchId: "" }); setSpotItemIds([]); }
      else alert(d.error);
    } catch { alert("Error creating count"); }
  };

  const startCount = async (id: number) => {
    const r = await authFetch(`${API}/inventory/stock-counts/${id}/start`, { method: "PUT" });
    const d = await r.json();
    if (!d.success) { alert(d.error || "Error"); return; }
    qc.invalidateQueries({ queryKey: ["stock-counts"] }); loadDetail(id);
  };

  const cancelCount = async (id: number) => {
    if (!confirm("Cancel this stock count?")) return;
    const r = await authFetch(`${API}/inventory/stock-counts/${id}/cancel`, { method: "PUT" });
    if (!r.ok) { const d = await r.json().catch(() => ({})); alert(d.error || "Error cancelling"); return; }
    qc.invalidateQueries({ queryKey: ["stock-counts"] }); loadDetail(id);
  };

  const saveEntry = async (sheetId: number) => {
    const entry = countEntries[sheetId];
    if (!entry || entry.qty === "") return;
    const r = await authFetch(`${API}/inventory/stock-count-sheets/${sheetId}`, { method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ countedQty: parseFloat(entry.qty), countedBy: "admin", remarks: entry.remarks || undefined }) });
    const d = await r.json();
    if (d.success) loadDetail(selectedId!);
  };

  const saveBatchEntries = async () => {
    const entries = Object.entries(countEntries).filter(([_, v]) => v.qty !== "").map(([id, v]) => ({
      sheetId: parseInt(id), countedQty: parseFloat(v.qty), countedBy: "admin", remarks: v.remarks || undefined
    }));
    if (entries.length === 0) return;
    const r = await authFetch(`${API}/inventory/stock-count-sheets/batch`, { method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ entries }) });
    if (!r.ok) { const d = await r.json().catch(() => ({})); alert(d.error || "Error saving batch"); return; }
    setCountEntries({}); loadDetail(selectedId!);
  };

  const submitCount = async (id: number) => {
    const r = await authFetch(`${API}/inventory/stock-counts/${id}/submit`, { method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ submittedBy: "admin" }) });
    const d = await r.json();
    if (!d.success) { alert(d.error || "Error submitting"); return; }
    alert("Submitted for approval"); loadDetail(id); qc.invalidateQueries({ queryKey: ["stock-counts"] });
  };

  const approveCount = async (id: number, action: string) => {
    const remarks = action === "reject" ? prompt("Rejection reason:") || "" : "";
    const r = await authFetch(`${API}/inventory/stock-counts/${id}/approve`, { method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ approvedBy: "admin", action, remarks }) });
    const d = await r.json();
    if (d.success) {
      if (action === "approve") alert(`Approved. ${d.adjustmentsPosted} stock adjustments posted.`);
      else alert("Rejected. Count reset for recount.");
      loadDetail(id); qc.invalidateQueries({ queryKey: ["stock-counts"] });
    } else alert(d.error || "Error");
  };

  const printCountSheet = () => {
    if (!detail) return;
    const doc = new jsPDF();
    doc.setFontSize(14); doc.text(`Stock Count Sheet - ${detail.schedule.title || ""}`, 14, 20);
    doc.setFontSize(9);
    doc.text(`Type: ${detail.schedule.count_type} | Date: ${detail.schedule.scheduled_date} | Status: ${detail.schedule.status}`, 14, 28);
    const rows = detail.sheets.map((s: any, i: number) => [
      i + 1, s.item_code, s.item_name, s.batch_no || "--", s.unit_of_measure || "Nos", "", ""
    ]);
    autoTable(doc, {
      startY: 34, head: [["#", "Code", "Item", "Batch", "UoM", "Counted Qty", "Remarks"]],
      body: rows, styles: { fontSize: 7, cellPadding: 2 },
      headStyles: { fillColor: [30, 30, 30] },
    });
    doc.save(`StockCount_${detail.schedule.id}.pdf`);
  };

  const StatusBadge = ({ status }: { status: string }) => {
    const c: Record<string, string> = { scheduled: "bg-blue-100 text-blue-700", in_progress: "bg-amber-100 text-amber-700", completed: "bg-green-100 text-green-700", cancelled: "bg-gray-100 text-gray-500", pending: "bg-gray-100 text-gray-600", approved: "bg-green-100 text-green-700", rejected: "bg-red-100 text-red-700" };
    return <span className={`px-2 py-0.5 rounded text-[10px] font-medium uppercase tracking-wide ${c[status] || "bg-gray-100 text-gray-700"}`}>{status?.replace("_", " ")}</span>;
  };

  if (view === "create") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="sm" onClick={() => setView("list")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">Schedule Stock Count</h2>
        </div>
        <div className="border rounded-lg p-4 space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label className="text-xs">Count Type *</Label>
              <Select value={form.countType} onValueChange={v => setForm({ ...form, countType: v })}>
                <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="full">Full Count</SelectItem>
                  <SelectItem value="cycle">Cycle Count (ABC Class)</SelectItem>
                  <SelectItem value="spot">Spot Count (Selected Items)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {form.countType === "cycle" && (
              <div>
                <Label className="text-xs">ABC Class</Label>
                <Select value={form.abcClass} onValueChange={v => setForm({ ...form, abcClass: v })}>
                  <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Classes</SelectItem>
                    <SelectItem value="A">Class A (High Value)</SelectItem>
                    <SelectItem value="B">Class B (Medium Value)</SelectItem>
                    <SelectItem value="C">Class C (Low Value)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}
            <div><Label className="text-xs">Scheduled Date *</Label><Input type="date" value={form.scheduledDate} onChange={e => setForm({ ...form, scheduledDate: e.target.value })} className="mt-1" /></div>
            <div><Label className="text-xs">Title</Label><Input value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} placeholder="e.g. Q1 2026 Full Count" className="mt-1" /></div>
            <div>
              <Label className="text-xs">Branch</Label>
              <Select value={form.branchId || "all"} onValueChange={v => setForm({ ...form, branchId: v === "all" ? "" : v })}>
                <SelectTrigger className="mt-1"><SelectValue placeholder="All branches" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Branches</SelectItem>
                  {allBranches.map((b: any) => <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="col-span-2"><Label className="text-xs">Remarks</Label><Textarea value={form.remarks} onChange={e => setForm({ ...form, remarks: e.target.value })} rows={2} className="mt-1" /></div>
          </div>

          {form.countType === "spot" && (
            <div className="border-t pt-4">
              <h4 className="text-sm font-semibold mb-3">Select Items for Spot Count ({spotItemIds.length})</h4>
              <div className="relative mb-3">
                <div className="flex gap-2 items-center">
                  <div className="relative flex-1">
                    <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                    <Input value={spotSearch} onChange={e => setSpotSearch(e.target.value)} placeholder="Search items..." className="pl-9 h-9 text-sm" />
                  </div>
                  <BarcodeScanner onScan={(code) => {
                    const match = allItems.find((it: any) => it.barcode === code || it.itemCode === code);
                    if (match && !spotItemIds.includes(match.id)) setSpotItemIds([...spotItemIds, match.id]);
                    else setSpotSearch(code);
                  }} buttonSize="sm" buttonVariant="outline" label="Scan" />
                </div>
                {spotSearch && filteredSpotItems.length > 0 && (
                  <div className="absolute z-10 w-full mt-1 bg-white border rounded-lg shadow-lg max-h-48 overflow-y-auto">
                    {filteredSpotItems.map((it: any) => (
                      <div key={it.id} className="flex items-center justify-between px-3 py-2 text-xs hover:bg-muted/30 cursor-pointer border-b last:border-0" onClick={() => { setSpotItemIds([...spotItemIds, it.id]); setSpotSearch(""); }}>
                        <span className="font-mono text-muted-foreground mr-2">{it.itemCode}</span>
                        <span className="flex-1">{it.name}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              {spotItemIds.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {spotItemIds.map(id => {
                    const item = allItems.find((it: any) => it.id === id);
                    return (
                      <span key={id} className="inline-flex items-center gap-1 px-2 py-1 bg-muted rounded text-xs">
                        {item?.name || `Item #${id}`}
                        <button onClick={() => setSpotItemIds(spotItemIds.filter(i => i !== id))} className="text-muted-foreground hover:text-red-500"><X className="h-3 w-3" /></button>
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setView("list")}>Cancel</Button>
            <Button onClick={createCount} disabled={!form.scheduledDate || (form.countType === "spot" && spotItemIds.length === 0)}>Schedule Count</Button>
          </div>
        </div>
      </div>
    );
  }

  if ((view === "detail" || view === "count-entry") && detail) {
    const sched = detail.schedule;
    const sheets: any[] = detail.sheets || [];
    const approval = detail.approval;
    const totalItems = sheets.length;
    const countedItems = sheets.filter((s: any) => s.counted_qty !== null).length;
    const varianceItems = sheets.filter((s: any) => s.variance_qty && parseFloat(s.variance_qty) !== 0).length;
    const highVarianceItems = sheets.filter((s: any) => s.variance_pct && parseFloat(s.variance_pct) > 2).length;
    const totalVarianceValue = sheets.reduce((s: number, sh: any) => s + Math.abs(parseFloat(sh.variance_value || 0)), 0);
    const shortageValue = sheets.filter((s: any) => parseFloat(s.variance_qty || 0) > 0).reduce((s: number, sh: any) => s + Math.abs(parseFloat(sh.variance_value || 0)), 0);
    const excessValue = sheets.filter((s: any) => parseFloat(s.variance_qty || 0) < 0).reduce((s: number, sh: any) => s + Math.abs(parseFloat(sh.variance_value || 0)), 0);

    const filteredSheets = sheets.filter((s: any) => {
      if (varianceFilter === "variance") return s.counted_qty !== null && parseFloat(s.variance_qty || 0) !== 0;
      if (varianceFilter === "high") return s.variance_pct !== null && parseFloat(s.variance_pct || 0) > 2;
      return true;
    });

    const barcodeScan = async (code: string) => {
      const r = await authFetch(`${API}/inventory/stock-counts/barcode-lookup/${code}?scheduleId=${selectedId}`);
      const d = await r.json();
      if (d.length > 0) {
        const el = document.getElementById(`count-input-${d[0].id}`);
        if (el) { (el as HTMLInputElement).focus(); (el as HTMLInputElement).scrollIntoView({ behavior: "smooth", block: "center" }); }
      } else alert("Item not found in this count");
    };

    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Button variant="ghost" size="sm" onClick={() => { setView("list"); setDetail(null); setCountEntries({}); setShowSystemQty(false); }}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
            <div>
              <h2 className="text-lg font-semibold">{sched.title || `Stock Count #${sched.id}`}</h2>
              <p className="text-xs text-muted-foreground">{sched.count_type} count -- {sched.scheduled_date}{sched.branch_name ? ` -- ${sched.branch_name}` : ""}</p>
            </div>
            <StatusBadge status={sched.status} />
            {approval && <StatusBadge status={`approval: ${approval.status}`} />}
          </div>
          <div className="flex gap-2">
            {sched.status === "scheduled" && <Button size="sm" onClick={() => startCount(sched.id)}>Start Count</Button>}
            {sched.status === "in_progress" && <Button size="sm" variant="outline" onClick={() => setView(view === "count-entry" ? "detail" : "count-entry")}>{view === "count-entry" ? "View Summary" : "Enter Counts"}</Button>}
            {sched.status === "in_progress" && countedItems === totalItems && !approval && <Button size="sm" onClick={() => submitCount(sched.id)}>Submit for Approval</Button>}
            {approval?.status === "pending" && (
              <>
                <Button size="sm" onClick={() => approveCount(sched.id, "approve")}>Approve & Post Adjustments</Button>
                <Button size="sm" variant="outline" className="text-red-600" onClick={() => approveCount(sched.id, "reject")}>Reject</Button>
              </>
            )}
            <Button size="sm" variant="outline" onClick={printCountSheet}><Printer className="h-3.5 w-3.5 mr-1" />Print Sheet</Button>
            {(sched.status === "scheduled" || sched.status === "in_progress") && <Button size="sm" variant="outline" className="text-red-600" onClick={() => cancelCount(sched.id)}>Cancel</Button>}
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <div className="border rounded-lg p-3"><p className="text-[10px] text-muted-foreground uppercase">Total Items</p><p className="text-xl font-bold">{totalItems}</p></div>
          <div className="border rounded-lg p-3"><p className="text-[10px] text-muted-foreground uppercase">Counted</p><p className="text-xl font-bold text-blue-700">{countedItems}/{totalItems}</p></div>
          <div className="border rounded-lg p-3"><p className="text-[10px] text-muted-foreground uppercase">Variance Items</p><p className="text-xl font-bold text-amber-600">{varianceItems}</p></div>
          <div className={`border rounded-lg p-3 ${highVarianceItems > 0 ? "border-red-300 bg-red-50" : ""}`}><p className="text-[10px] text-muted-foreground uppercase">High Variance (&gt;2%)</p><p className="text-xl font-bold text-red-600">{highVarianceItems}</p></div>
          <div className="border rounded-lg p-3"><p className="text-[10px] text-muted-foreground uppercase">Total Variance Value</p><p className="text-xl font-bold">Rs {totalVarianceValue.toFixed(0)}</p><p className="text-[9px] text-muted-foreground">Shortage: Rs {shortageValue.toFixed(0)} | Excess: Rs {excessValue.toFixed(0)}</p></div>
        </div>

        {view === "count-entry" && sched.status === "in_progress" && (
          <div className="border border-blue-200 bg-blue-50/50 rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">Count Entry</h3>
              <div className="flex items-center gap-3">
                <BarcodeScanner onScan={barcodeScan} buttonSize="sm" buttonVariant="outline" label="Scan Item" />
                <Button size="sm" variant="outline" onClick={saveBatchEntries} disabled={Object.values(countEntries).filter(v => v.qty !== "").length === 0}>Save All ({Object.values(countEntries).filter(v => v.qty !== "").length})</Button>
              </div>
            </div>
            <div className="space-y-1 max-h-[50vh] overflow-y-auto">
              {sheets.filter((s: any) => s.counted_qty === null).map((s: any) => (
                <div key={s.id} id={`count-row-${s.id}`} className="flex items-center gap-3 p-2 bg-white rounded border">
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-medium truncate">{s.item_name}</p>
                    <p className="text-[10px] text-muted-foreground">{s.item_code}{s.batch_no ? ` | Batch: ${s.batch_no}` : ""}{s.expiry_date ? ` | Exp: ${s.expiry_date}` : ""}</p>
                  </div>
                  <Input id={`count-input-${s.id}`} type="number" placeholder="Qty"
                    value={countEntries[s.id]?.qty ?? ""} onChange={e => setCountEntries({ ...countEntries, [s.id]: { ...countEntries[s.id], qty: e.target.value, remarks: countEntries[s.id]?.remarks || "" } })}
                    className="h-8 w-24 text-sm text-right" min={0} />
                  <Input placeholder="Remarks" value={countEntries[s.id]?.remarks ?? ""}
                    onChange={e => setCountEntries({ ...countEntries, [s.id]: { ...countEntries[s.id], qty: countEntries[s.id]?.qty || "", remarks: e.target.value } })}
                    className="h-8 w-32 text-xs" />
                  <Button size="sm" className="h-8" onClick={() => saveEntry(s.id)} disabled={!countEntries[s.id]?.qty}>Save</Button>
                </div>
              ))}
              {sheets.filter((s: any) => s.counted_qty === null).length === 0 && (
                <p className="text-sm text-green-700 font-medium text-center py-4">All items counted</p>
              )}
            </div>
          </div>
        )}

        <div className="flex items-center gap-3 mb-2">
          <div className="flex gap-1">
            {(["all", "variance", "high"] as const).map(f => (
              <Button key={f} size="sm" variant={varianceFilter === f ? "default" : "outline"} className="h-7 text-xs" onClick={() => setVarianceFilter(f)}>
                {f === "all" ? "All Items" : f === "variance" ? "With Variance" : "High Variance"}
              </Button>
            ))}
          </div>
          {(sched.status === "in_progress" || approval) && (
            <label className="flex items-center gap-1.5 text-xs cursor-pointer">
              <input type="checkbox" checked={showSystemQty} onChange={e => setShowSystemQty(e.target.checked)} />
              Show System Qty
            </label>
          )}
        </div>

        <div className="border rounded-lg overflow-x-auto max-h-[50vh]">
          <table className="w-full text-sm">
            <thead className="sticky top-0"><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
              <th className="p-2.5">Code</th><th className="p-2.5">Item</th><th className="p-2.5">Batch</th><th className="p-2.5">Expiry</th>
              {showSystemQty && <th className="p-2.5 text-right">System Qty</th>}
              <th className="p-2.5 text-right">Counted</th>
              {showSystemQty && <><th className="p-2.5 text-right">Variance</th><th className="p-2.5 text-right">Var %</th><th className="p-2.5 text-right">Var Value</th></>}
              <th className="p-2.5">Counted By</th>
            </tr></thead>
            <tbody>
              {filteredSheets.map((s: any) => {
                const vPct = parseFloat(s.variance_pct || 0);
                const vQty = parseFloat(s.variance_qty || 0);
                const isHigh = vPct > 2 && s.counted_qty !== null;
                return (
                  <tr key={s.id} className={`border-b last:border-0 ${isHigh ? "bg-red-50" : vQty !== 0 && s.counted_qty !== null ? "bg-amber-50/50" : ""}`}>
                    <td className="p-2.5 text-xs font-mono text-muted-foreground">{s.item_code}</td>
                    <td className="p-2.5 text-xs">{s.item_name}</td>
                    <td className="p-2.5 text-xs">{s.batch_no || "--"}</td>
                    <td className="p-2.5 text-xs">{s.expiry_date || "--"}</td>
                    {showSystemQty && <td className="p-2.5 text-xs text-right">{parseFloat(s.system_qty).toFixed(0)}</td>}
                    <td className="p-2.5 text-xs text-right font-medium">{s.counted_qty !== null ? parseFloat(s.counted_qty).toFixed(0) : <span className="text-muted-foreground">--</span>}</td>
                    {showSystemQty && (
                      <>
                        <td className={`p-2.5 text-xs text-right font-medium ${vQty > 0 ? "text-red-600" : vQty < 0 ? "text-green-600" : ""}`}>{s.counted_qty !== null ? (vQty > 0 ? `-${Math.abs(vQty).toFixed(0)}` : vQty < 0 ? `+${Math.abs(vQty).toFixed(0)}` : "0") : "--"}</td>
                        <td className={`p-2.5 text-xs text-right ${isHigh ? "text-red-700 font-bold" : ""}`}>{s.counted_qty !== null ? `${vPct.toFixed(1)}%` : "--"}</td>
                        <td className="p-2.5 text-xs text-right">{s.counted_qty !== null ? `Rs ${Math.abs(parseFloat(s.variance_value || 0)).toFixed(0)}` : "--"}</td>
                      </>
                    )}
                    <td className="p-2.5 text-xs text-muted-foreground">{s.counted_by || "--"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  const scheduled = counts.filter((c: any) => c.status === "scheduled");
  const inProgress = counts.filter((c: any) => c.status === "in_progress");
  const completed = counts.filter((c: any) => c.status === "completed");

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">Physical Stock Count / Stocktaking</h2>
        <Button size="sm" onClick={() => setView("create")}><Plus className="h-4 w-4 mr-1" />Schedule Count</Button>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div className="border rounded-lg p-3"><p className="text-[10px] text-muted-foreground uppercase">Total Counts</p><p className="text-2xl font-bold">{counts.length}</p></div>
        <div className="border rounded-lg p-3"><p className="text-[10px] text-muted-foreground uppercase">Scheduled</p><p className="text-2xl font-bold text-blue-700">{scheduled.length}</p></div>
        <div className="border rounded-lg p-3 border-amber-200 bg-amber-50/30"><p className="text-[10px] text-muted-foreground uppercase">In Progress</p><p className="text-2xl font-bold text-amber-600">{inProgress.length}</p></div>
        <div className="border rounded-lg p-3"><p className="text-[10px] text-muted-foreground uppercase">Completed</p><p className="text-2xl font-bold text-green-700">{completed.length}</p></div>
      </div>

      {counts.length === 0 ? (
        <div className="border rounded-lg p-12 text-center text-muted-foreground text-sm">No stock counts scheduled yet</div>
      ) : (
        <div className="space-y-3">
          {counts.map((c: any) => (
            <div key={c.id} className={`border rounded-lg p-4 hover:bg-muted/10 cursor-pointer transition-colors ${c.status === "in_progress" ? "border-amber-300 bg-amber-50/20" : ""}`}
              onClick={() => { loadDetail(c.id); setView("detail"); }}>
              <div className="flex items-start justify-between">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold">{c.title || `Stock Count #${c.id}`}</span>
                    <StatusBadge status={c.status} />
                    {c.approval_status && <StatusBadge status={`approval: ${c.approval_status}`} />}
                  </div>
                  <div className="flex items-center gap-3 mt-1">
                    <span className="text-xs text-muted-foreground"><Calendar className="h-3 w-3 inline mr-1" />{c.scheduled_date}</span>
                    <span className="text-xs text-muted-foreground">{c.count_type}{c.abc_class !== "all" ? ` (Class ${c.abc_class})` : ""}</span>
                    {c.branch_name && <span className="text-xs text-muted-foreground">{c.branch_name}</span>}
                  </div>
                </div>
                <div className="text-right">
                  <p className="text-sm font-medium">{c.counted_items}/{c.total_items} items</p>
                  {parseInt(c.variance_items) > 0 && <p className="text-xs text-amber-600">{c.variance_items} with variance</p>}
                </div>
              </div>
              {c.status === "in_progress" && parseInt(c.total_items) > 0 && (
                <div className="mt-2 h-1.5 bg-gray-200 rounded-full overflow-hidden">
                  <div className="h-full bg-amber-500 rounded-full transition-all" style={{ width: `${(parseInt(c.counted_items) / parseInt(c.total_items)) * 100}%` }} />
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ProcurementTab() {
  const [view, setView] = useState<"contracts" | "rfq-list" | "rfq-create" | "rfq-detail" | "contract-create">("contracts");
  const [selectedRfq, setSelectedRfq] = useState<any>(null);
  const { data: contracts = [] } = useFetch<any[]>(["inv-rate-contracts"], "/inventory/rate-contracts");
  const { data: rfqs = [] } = useFetch<any[]>(["inv-quotations"], "/inventory/quotations");
  const { data: allItems = [] } = useFetch<any[]>(["inv-items-all"], "/inventory/items");
  const { data: allVendors = [] } = useFetch<any[]>(["inv-vendors"], "/inventory/vendors");
  const { data: expiryAlerts = [] } = useFetch<any[]>(["inv-rc-expiry"], "/inventory/rate-contracts/expiry-alerts");
  const { data: rcReport = [] } = useFetch<any[]>(["inv-rc-report"], "/inventory/rate-contracts/report");
  const qc = useQueryClient();

  const [rcForm, setRcForm] = useState<any>({ vendorId: "", title: "", validFrom: "", validTo: "", termsConditions: "" });
  const [rcItems, setRcItems] = useState<any[]>([]);
  const [rcItemSearch, setRcItemSearch] = useState("");

  const [rfqForm, setRfqForm] = useState<any>({ title: "", submissionDeadline: "", remarks: "" });
  const [rfqItems, setRfqItems] = useState<any[]>([]);
  const [rfqVendors, setRfqVendors] = useState<number[]>([]);
  const [rfqItemSearch, setRfqItemSearch] = useState("");
  const [rfqStep, setRfqStep] = useState(1);

  const [rfqDetail, setRfqDetail] = useState<any>(null);
  const [responseEditing, setResponseEditing] = useState<number | null>(null);
  const [responseItems, setResponseItems] = useState<any[]>([]);

  const [showReport, setShowReport] = useState(false);

  const filteredRcItems = allItems.filter((it: any) =>
    (it.name?.toLowerCase().includes(rcItemSearch.toLowerCase()) || it.itemCode?.toLowerCase().includes(rcItemSearch.toLowerCase()) || it.barcode?.toLowerCase().includes(rcItemSearch.toLowerCase())) &&
    !rcItems.find(i => i.itemId === it.id)
  ).slice(0, 8);

  const filteredRfqItems = allItems.filter((it: any) =>
    (it.name?.toLowerCase().includes(rfqItemSearch.toLowerCase()) || it.itemCode?.toLowerCase().includes(rfqItemSearch.toLowerCase()) || it.barcode?.toLowerCase().includes(rfqItemSearch.toLowerCase())) &&
    !rfqItems.find(i => i.itemId === it.id)
  ).slice(0, 8);

  const createContract = async () => {
    const missing: string[] = [];
    if (!rcForm.vendorId) missing.push("Vendor");
    if (!rcForm.validFrom) missing.push("Valid From");
    if (!rcForm.validTo) missing.push("Valid To");
    if (rcItems.length === 0) missing.push("at least one Item");
    if (missing.length > 0) { alert("Please provide: " + missing.join(", ")); return; }
    try {
      const payload = {
        vendorId: parseInt(rcForm.vendorId),
        title: rcForm.title || undefined,
        validFrom: rcForm.validFrom,
        validTo: rcForm.validTo,
        termsConditions: rcForm.termsConditions || undefined,
        items: rcItems.map((it: any) => ({
          itemId: Number(it.itemId),
          contractRate: String(it.contractRate ?? "0"),
          gstRate: String(it.gstRate ?? "18"),
          minOrderQty: it.minOrderQty != null ? Number(it.minOrderQty) : undefined,
          maxOrderQty: it.maxOrderQty != null ? Number(it.maxOrderQty) : undefined,
        })),
      };
      const r = await authFetch(`${API}/inventory/rate-contracts`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const d = await r.json().catch(() => ({}));
      if (r.ok && d.success) { alert(`Contract ${d.contractNumber} created`); qc.invalidateQueries({ queryKey: ["inv-rate-contracts"] }); setView("contracts"); setRcForm({ vendorId: "", title: "", validFrom: "", validTo: "", termsConditions: "" }); setRcItems([]); }
      else alert(d.error || `Error creating contract (HTTP ${r.status})`);
    } catch (err: any) { alert("Error creating contract: " + (err?.message || "network error")); }
  };

  const activateContract = async (cn: string) => {
    await authFetch(`${API}/inventory/rate-contracts/${cn}/activate`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ approvedBy: "admin" }) });
    qc.invalidateQueries({ queryKey: ["inv-rate-contracts"] });
  };

  const terminateContract = async (cn: string) => {
    if (!confirm("Terminate this contract?")) return;
    await authFetch(`${API}/inventory/rate-contracts/${cn}/terminate`, { method: "PUT" });
    qc.invalidateQueries({ queryKey: ["inv-rate-contracts"] });
  };

  const createRfq = async () => {
    if (!rfqForm.title || rfqItems.length === 0 || rfqVendors.length === 0) { alert("Complete all steps"); return; }
    try {
      const r = await authFetch(`${API}/inventory/quotations`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...rfqForm, items: rfqItems, invitedVendors: rfqVendors, createdBy: "admin" }) });
      const d = await r.json();
      if (d.success) { alert(`RFQ ${d.rfqNumber} created`); qc.invalidateQueries({ queryKey: ["inv-quotations"] }); setView("rfq-list"); setRfqStep(1); setRfqForm({ title: "", submissionDeadline: "", remarks: "" }); setRfqItems([]); setRfqVendors([]); }
      else alert(d.error);
    } catch { alert("Error creating RFQ"); }
  };

  const loadRfqDetail = async (id: number) => {
    try {
      const r = await authFetch(`${API}/inventory/quotations/${id}`);
      if (!r.ok) { alert("Failed to load RFQ details"); return; }
      const d = await r.json();
      setRfqDetail(d); setSelectedRfq(d); setView("rfq-detail");
    } catch { alert("Error loading RFQ details"); }
  };

  const sendRfq = async (id: number) => {
    await authFetch(`${API}/inventory/quotations/${id}/send`, { method: "PUT" });
    loadRfqDetail(id); qc.invalidateQueries({ queryKey: ["inv-quotations"] });
  };

  const closeRfq = async (id: number) => {
    await authFetch(`${API}/inventory/quotations/${id}/close`, { method: "PUT" });
    loadRfqDetail(id); qc.invalidateQueries({ queryKey: ["inv-quotations"] });
  };

  const submitResponse = async (respId: number) => {
    await authFetch(`${API}/inventory/quotation-responses/${respId}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ items: responseItems }) });
    setResponseEditing(null); if (rfqDetail) loadRfqDetail(rfqDetail.id);
  };

  const generateCs = async (id: number) => {
    const r = await authFetch(`${API}/inventory/quotations/${id}/generate-cs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ generatedBy: "admin" }) });
    const d = await r.json();
    if (d.success) loadRfqDetail(id); else alert(d.error || "Error generating CS");
  };

  const awardRfq = async (id: number, vendorId: number, convertTo: string) => {
    const r = await authFetch(`${API}/inventory/quotations/${id}/award`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ vendorId, approvedBy: "admin", convertTo, validFrom: new Date().toISOString().split("T")[0], validTo: new Date(Date.now() + 365 * 86400000).toISOString().split("T")[0] }) });
    const d = await r.json();
    if (d.success) { alert(`Awarded! Converted to ${d.convertedTo}: ${d.contractNumber || d.poNumber}`); loadRfqDetail(id); qc.invalidateQueries({ queryKey: ["inv-rate-contracts"] }); qc.invalidateQueries({ queryKey: ["inv-quotations"] }); }
    else alert(d.error);
  };

  const StatusBadge = ({ status }: { status: string }) => {
    const colors: Record<string, string> = { active: "bg-green-100 text-green-800", draft: "bg-gray-100 text-gray-700", expired: "bg-red-100 text-red-700", terminated: "bg-red-100 text-red-700", sent: "bg-blue-100 text-blue-700", closed: "bg-amber-100 text-amber-700", awarded: "bg-green-100 text-green-800", pending: "bg-gray-100 text-gray-600", submitted: "bg-blue-100 text-blue-700", shortlisted: "bg-green-100 text-green-700", rejected: "bg-red-100 text-red-700" };
    return <span className={`px-2 py-0.5 rounded text-[10px] font-medium uppercase tracking-wide ${colors[status] || "bg-gray-100 text-gray-700"}`}>{status}</span>;
  };

  const daysUntilExpiry = (d: string) => { const diff = Math.ceil((new Date(d).getTime() - Date.now()) / 86400000); return diff; };

  if (view === "contract-create") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="sm" onClick={() => setView("contracts")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">New Rate Contract</h2>
        </div>
        <div className="border rounded-lg p-4 space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label className="text-xs">Vendor *</Label>
              <Select value={rcForm.vendorId} onValueChange={v => setRcForm({ ...rcForm, vendorId: v })}>
                <SelectTrigger className="mt-1"><SelectValue placeholder="Select vendor" /></SelectTrigger>
                <SelectContent>{allVendors.map((v: any) => <SelectItem key={v.id} value={String(v.id)}>{v.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div><Label className="text-xs">Title</Label><Input value={rcForm.title} onChange={e => setRcForm({ ...rcForm, title: e.target.value })} placeholder="e.g. Annual Supply 2026-27" className="mt-1" /></div>
            <div><Label className="text-xs">Valid From *</Label><Input type="date" value={rcForm.validFrom} onChange={e => setRcForm({ ...rcForm, validFrom: e.target.value })} className="mt-1" /></div>
            <div><Label className="text-xs">Valid To *</Label><Input type="date" value={rcForm.validTo} onChange={e => setRcForm({ ...rcForm, validTo: e.target.value })} className="mt-1" /></div>
          </div>
          <div>
            <Label className="text-xs">Terms & Conditions</Label>
            <Textarea value={rcForm.termsConditions} onChange={e => setRcForm({ ...rcForm, termsConditions: e.target.value })} rows={2} className="mt-1" />
          </div>
          <div className="border-t pt-4">
            <h4 className="text-sm font-semibold mb-3">Contract Items ({rcItems.length})</h4>
            <div className="relative mb-3">
              <div className="flex gap-2 items-center">
                <div className="relative flex-1">
                  <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                  <Input value={rcItemSearch} onChange={e => setRcItemSearch(e.target.value)} placeholder="Search items or scan barcode..." className="pl-9 h-9 text-sm" />
                </div>
                <BarcodeScanner onScan={(code) => {
                  const match = allItems.find((it: any) => it.barcode === code || it.itemCode === code);
                  if (match) { setRcItems([...rcItems, { itemId: match.id, itemName: match.name, contractRate: match.unitCost || "0", gstRate: match.gstRate || "18" }]); }
                  else setRcItemSearch(code);
                }} buttonSize="sm" buttonVariant="outline" label="Scan" />
              </div>
              {rcItemSearch && filteredRcItems.length > 0 && (
                <div className="absolute z-10 w-full mt-1 bg-white border rounded-lg shadow-lg max-h-48 overflow-y-auto">
                  {filteredRcItems.map((it: any) => (
                    <div key={it.id} className="flex items-center justify-between px-3 py-2 text-xs hover:bg-muted/30 cursor-pointer border-b last:border-0" onClick={() => { setRcItems([...rcItems, { itemId: it.id, itemName: it.name, contractRate: it.unitCost || "0", gstRate: it.gstRate || "18" }]); setRcItemSearch(""); }}>
                      <span className="font-mono text-muted-foreground mr-2">{it.itemCode}</span>
                      <span className="flex-1">{it.name}</span>
                      <span className="text-muted-foreground">Rs {it.unitCost || "0"}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
            {rcItems.length > 0 && (
              <div className="border rounded-lg overflow-hidden">
                <table className="w-full text-sm">
                  <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                    <th className="p-2.5">Item</th><th className="p-2.5 text-right">Rate</th><th className="p-2.5 text-right">GST %</th><th className="p-2.5 text-right">Max Qty/Order</th><th className="p-2.5 w-8"></th>
                  </tr></thead>
                  <tbody>
                    {rcItems.map((it, idx) => (
                      <tr key={idx} className="border-b last:border-0">
                        <td className="p-2.5 text-xs">{it.itemName}</td>
                        <td className="p-2.5"><Input type="number" value={it.contractRate} onChange={e => { const u = [...rcItems]; u[idx].contractRate = e.target.value; setRcItems(u); }} className="h-7 w-24 text-xs text-right ml-auto" /></td>
                        <td className="p-2.5"><Input type="number" value={it.gstRate} onChange={e => { const u = [...rcItems]; u[idx].gstRate = e.target.value; setRcItems(u); }} className="h-7 w-16 text-xs text-right ml-auto" /></td>
                        <td className="p-2.5"><Input type="number" value={it.maxOrderQty || ""} onChange={e => { const u = [...rcItems]; u[idx].maxOrderQty = parseInt(e.target.value) || undefined; setRcItems(u); }} className="h-7 w-20 text-xs text-right ml-auto" placeholder="No limit" /></td>
                        <td className="p-2.5"><button onClick={() => setRcItems(rcItems.filter((_, i) => i !== idx))} className="text-red-400 hover:text-red-600"><X className="h-3.5 w-3.5" /></button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          <div className="flex justify-end items-center gap-3 pt-2">
            {(() => {
              const miss: string[] = [];
              if (!rcForm.vendorId) miss.push("Vendor");
              if (!rcForm.validFrom) miss.push("Valid From");
              if (!rcForm.validTo) miss.push("Valid To");
              if (rcItems.length === 0) miss.push("Items");
              return miss.length > 0 ? <span className="text-xs text-amber-600">Missing: {miss.join(", ")}</span> : null;
            })()}
            <Button variant="outline" onClick={() => setView("contracts")}>Cancel</Button>
            <Button onClick={createContract}>Create Contract</Button>
          </div>
        </div>
      </div>
    );
  }

  if (view === "rfq-create") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="sm" onClick={() => { setView("rfq-list"); setRfqStep(1); }}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">New RFQ / Quotation Request</h2>
        </div>
        <div className="flex items-center gap-1 mb-4">
          {["Items", "Vendors", "Review & Send"].map((s, i) => (
            <div key={i} className="flex items-center gap-1">
              <div className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium ${rfqStep === i + 1 ? "bg-primary text-primary-foreground" : rfqStep > i + 1 ? "bg-green-100 text-green-700" : "bg-muted text-muted-foreground"}`}>
                <span className="w-4 h-4 rounded-full bg-white/20 flex items-center justify-center text-[10px]">{rfqStep > i + 1 ? <CheckCircle className="h-3 w-3" /> : i + 1}</span>
                {s}
              </div>
              {i < 2 && <ChevronRight className="h-3 w-3 text-muted-foreground" />}
            </div>
          ))}
        </div>

        {rfqStep === 1 && (
          <div className="border rounded-lg p-4 space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="col-span-2"><Label className="text-xs">RFQ Title *</Label><Input value={rfqForm.title} onChange={e => setRfqForm({ ...rfqForm, title: e.target.value })} placeholder="e.g. Annual Supply of Lab Reagents" className="mt-1" /></div>
              <div><Label className="text-xs">Submission Deadline</Label><Input type="date" value={rfqForm.submissionDeadline} onChange={e => setRfqForm({ ...rfqForm, submissionDeadline: e.target.value })} className="mt-1" /></div>
              <div><Label className="text-xs">Remarks</Label><Input value={rfqForm.remarks} onChange={e => setRfqForm({ ...rfqForm, remarks: e.target.value })} className="mt-1" /></div>
            </div>
            <div>
              <h4 className="text-sm font-semibold mb-3">Items ({rfqItems.length})</h4>
              <div className="relative mb-3">
                <div className="flex gap-2 items-center">
                  <div className="relative flex-1">
                    <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                    <Input value={rfqItemSearch} onChange={e => setRfqItemSearch(e.target.value)} placeholder="Search items or scan barcode..." className="pl-9 h-9 text-sm" />
                  </div>
                  <BarcodeScanner onScan={(code) => {
                    const match = allItems.find((it: any) => it.barcode === code || it.itemCode === code);
                    if (match) { setRfqItems([...rfqItems, { itemId: match.id, itemName: match.name, quantity: 100, unitOfMeasure: match.unitOfMeasure || "Nos" }]); }
                    else setRfqItemSearch(code);
                  }} buttonSize="sm" buttonVariant="outline" label="Scan" />
                </div>
                {rfqItemSearch && filteredRfqItems.length > 0 && (
                  <div className="absolute z-10 w-full mt-1 bg-white border rounded-lg shadow-lg max-h-48 overflow-y-auto">
                    {filteredRfqItems.map((it: any) => (
                      <div key={it.id} className="flex items-center justify-between px-3 py-2 text-xs hover:bg-muted/30 cursor-pointer border-b last:border-0" onClick={() => { setRfqItems([...rfqItems, { itemId: it.id, itemName: it.name, quantity: 100, unitOfMeasure: it.unitOfMeasure || "Nos" }]); setRfqItemSearch(""); }}>
                        <span className="font-mono text-muted-foreground mr-2">{it.itemCode}</span>
                        <span className="flex-1">{it.name}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              {rfqItems.length > 0 && (
                <div className="border rounded-lg overflow-hidden">
                  <table className="w-full text-sm">
                    <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                      <th className="p-2.5">Item</th><th className="p-2.5 text-right">Quantity</th><th className="p-2.5">UoM</th><th className="p-2.5 w-8"></th>
                    </tr></thead>
                    <tbody>{rfqItems.map((it, idx) => (
                      <tr key={idx} className="border-b last:border-0">
                        <td className="p-2.5 text-xs">{it.itemName}</td>
                        <td className="p-2.5"><Input type="number" value={it.quantity} onChange={e => { const u = [...rfqItems]; u[idx].quantity = parseInt(e.target.value) || 0; setRfqItems(u); }} className="h-7 w-24 text-xs text-right ml-auto" /></td>
                        <td className="p-2.5 text-xs">{it.unitOfMeasure}</td>
                        <td className="p-2.5"><button onClick={() => setRfqItems(rfqItems.filter((_, i) => i !== idx))} className="text-red-400 hover:text-red-600"><X className="h-3.5 w-3.5" /></button></td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
              )}
            </div>
            <div className="flex justify-end"><Button onClick={() => setRfqStep(2)} disabled={rfqItems.length === 0 || !rfqForm.title}>Next: Select Vendors</Button></div>
          </div>
        )}

        {rfqStep === 2 && (
          <div className="border rounded-lg p-4 space-y-4">
            <h4 className="text-sm font-semibold">Invite Vendors ({rfqVendors.length} selected)</h4>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {allVendors.map((v: any) => (
                <label key={v.id} className={`flex items-start gap-3 p-3 border rounded-lg cursor-pointer transition-colors ${rfqVendors.includes(v.id) ? "border-primary bg-primary/5" : "hover:bg-muted/30"}`}>
                  <input type="checkbox" checked={rfqVendors.includes(v.id)} onChange={e => { if (e.target.checked) setRfqVendors([...rfqVendors, v.id]); else setRfqVendors(rfqVendors.filter(id => id !== v.id)); }} className="mt-0.5" />
                  <div>
                    <p className="text-sm font-medium">{v.name}</p>
                    <p className="text-[10px] text-muted-foreground">{v.contactPerson} -- {v.city}, {v.state}</p>
                    {v.gstin && <p className="text-[10px] font-mono text-muted-foreground">GSTIN: {v.gstin}</p>}
                  </div>
                </label>
              ))}
            </div>
            <div className="flex justify-between">
              <Button variant="outline" onClick={() => setRfqStep(1)}>Back</Button>
              <Button onClick={() => setRfqStep(3)} disabled={rfqVendors.length === 0}>Next: Review</Button>
            </div>
          </div>
        )}

        {rfqStep === 3 && (
          <div className="border rounded-lg p-4 space-y-4">
            <h4 className="text-sm font-semibold">Review & Create RFQ</h4>
            <div className="grid grid-cols-2 gap-4 text-sm">
              <div><span className="text-xs text-muted-foreground">Title:</span> <span className="font-medium">{rfqForm.title}</span></div>
              <div><span className="text-xs text-muted-foreground">Deadline:</span> <span className="font-medium">{rfqForm.submissionDeadline || "Not set"}</span></div>
              <div><span className="text-xs text-muted-foreground">Items:</span> <span className="font-medium">{rfqItems.length}</span></div>
              <div><span className="text-xs text-muted-foreground">Vendors Invited:</span> <span className="font-medium">{rfqVendors.length}</span></div>
            </div>
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-sm">
                <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b"><th className="p-2.5">Item</th><th className="p-2.5 text-right">Qty</th><th className="p-2.5">UoM</th></tr></thead>
                <tbody>{rfqItems.map((it, idx) => (<tr key={idx} className="border-b last:border-0"><td className="p-2.5 text-xs">{it.itemName}</td><td className="p-2.5 text-xs text-right">{it.quantity}</td><td className="p-2.5 text-xs">{it.unitOfMeasure}</td></tr>))}</tbody>
              </table>
            </div>
            <p className="text-xs text-muted-foreground">Vendors: {rfqVendors.map(id => allVendors.find((v: any) => v.id === id)?.name).filter(Boolean).join(", ")}</p>
            <div className="flex justify-between">
              <Button variant="outline" onClick={() => setRfqStep(2)}>Back</Button>
              <Button onClick={createRfq}>Create RFQ</Button>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (view === "rfq-detail" && rfqDetail) {
    const rfqItemsList = typeof rfqDetail.items === "string" ? JSON.parse(rfqDetail.items) : rfqDetail.items;
    const cs = rfqDetail.comparativeStatement;
    const csItems = cs ? (typeof cs.cs_data === "string" ? JSON.parse(cs.cs_data) : cs.cs_data)?.items || [] : [];

    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Button variant="ghost" size="sm" onClick={() => setView("rfq-list")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
            <div>
              <h2 className="text-lg font-semibold">{rfqDetail.rfq_number}</h2>
              <p className="text-xs text-muted-foreground">{rfqDetail.title}</p>
            </div>
            <StatusBadge status={rfqDetail.status} />
          </div>
          <div className="flex gap-2">
            {rfqDetail.status === "draft" && <Button size="sm" variant="outline" onClick={() => sendRfq(rfqDetail.id)}>Send to Vendors</Button>}
            {(rfqDetail.status === "sent" || rfqDetail.status === "draft") && <Button size="sm" variant="outline" onClick={() => closeRfq(rfqDetail.id)}>Close Submissions</Button>}
            {(rfqDetail.responses || []).some((r: any) => r.status === "submitted") && !cs && (
              <Button size="sm" onClick={() => generateCs(rfqDetail.id)}>Generate Comparative Statement</Button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div className="border rounded-lg p-3"><p className="text-[10px] text-muted-foreground uppercase">Items</p><p className="text-xl font-bold">{rfqItemsList.length}</p></div>
          <div className="border rounded-lg p-3"><p className="text-[10px] text-muted-foreground uppercase">Vendors Invited</p><p className="text-xl font-bold">{(rfqDetail.responses || []).length}</p></div>
          <div className="border rounded-lg p-3"><p className="text-[10px] text-muted-foreground uppercase">Responses</p><p className="text-xl font-bold">{(rfqDetail.responses || []).filter((r: any) => r.status === "submitted").length}</p></div>
          <div className="border rounded-lg p-3"><p className="text-[10px] text-muted-foreground uppercase">Deadline</p><p className="text-sm font-bold">{rfqDetail.submission_deadline || "Not set"}</p></div>
        </div>

        <div>
          <h3 className="text-sm font-semibold mb-2">Vendor Responses</h3>
          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                <th className="p-2.5">Vendor</th><th className="p-2.5">Status</th><th className="p-2.5 text-right">Total Amount</th><th className="p-2.5">Submitted</th><th className="p-2.5 text-right">Actions</th>
              </tr></thead>
              <tbody>
                {(rfqDetail.responses || []).map((r: any) => (
                  <tr key={r.id} className="border-b last:border-0">
                    <td className="p-2.5 text-xs font-medium">{r.vendor_name}</td>
                    <td className="p-2.5"><StatusBadge status={r.status} /></td>
                    <td className="p-2.5 text-xs text-right font-mono">{r.status === "submitted" ? `Rs ${parseFloat(r.total_amount || 0).toFixed(2)}` : "--"}</td>
                    <td className="p-2.5 text-xs text-muted-foreground">{r.submitted_at ? new Date(r.submitted_at).toLocaleDateString() : "--"}</td>
                    <td className="p-2.5 text-right">
                      {r.status === "pending" && (
                        <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => {
                          setResponseEditing(r.id);
                          setResponseItems(rfqItemsList.map((it: any) => ({ itemId: it.itemId, quotedRate: "", remarks: "" })));
                        }}>Enter Quote</Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {responseEditing && (
          <Dialog open={!!responseEditing} onOpenChange={() => setResponseEditing(null)}>
            <DialogContent className="max-w-lg">
              <DialogHeader><DialogTitle>Enter Vendor Quote</DialogTitle></DialogHeader>
              <div className="space-y-3">
                {responseItems.map((ri, idx) => {
                  const item = rfqItemsList.find((it: any) => it.itemId === ri.itemId);
                  return (
                    <div key={idx} className="flex items-center gap-3">
                      <span className="text-xs flex-1">{item?.itemName || `Item #${ri.itemId}`}</span>
                      <Input type="number" value={ri.quotedRate} onChange={e => { const u = [...responseItems]; u[idx].quotedRate = e.target.value; setResponseItems(u); }} placeholder="Rate" className="h-7 w-28 text-xs" />
                    </div>
                  );
                })}
                <div className="flex justify-end gap-2">
                  <Button variant="outline" size="sm" onClick={() => setResponseEditing(null)}>Cancel</Button>
                  <Button size="sm" onClick={() => submitResponse(responseEditing)} disabled={responseItems.some(r => !r.quotedRate)}>Submit Quote</Button>
                </div>
              </div>
            </DialogContent>
          </Dialog>
        )}

        {cs && csItems.length > 0 && (
          <div>
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-sm font-semibold">Comparative Statement</h3>
              {cs.l1_vendor_id && rfqDetail.status !== "awarded" && (
                <div className="flex gap-2">
                  <Button size="sm" onClick={() => awardRfq(rfqDetail.id, cs.l1_vendor_id, "rate_contract")}>Award as Rate Contract</Button>
                  <Button size="sm" variant="outline" onClick={() => awardRfq(rfqDetail.id, cs.l1_vendor_id, "po")}>Award as PO</Button>
                </div>
              )}
            </div>
            <div className="border rounded-lg overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                    <th className="p-2.5 sticky left-0 bg-muted/50">Item</th>
                    <th className="p-2.5 text-right">Qty</th>
                    {(() => {
                      const vendorNames = new Set<string>();
                      csItems.forEach((ci: any) => ci.vendorQuotes?.forEach((vq: any) => vendorNames.add(vq.vendorName)));
                      return Array.from(vendorNames).map(name => <th key={name} className="p-2.5 text-right">{name}</th>);
                    })()}
                  </tr>
                </thead>
                <tbody>
                  {csItems.map((ci: any, idx: number) => {
                    const vendorNames: string[] = [];
                    const allVendorNames = new Set<string>();
                    csItems.forEach((c: any) => c.vendorQuotes?.forEach((vq: any) => allVendorNames.add(vq.vendorName)));
                    return (
                      <tr key={idx} className="border-b last:border-0">
                        <td className="p-2.5 text-xs font-medium sticky left-0 bg-white">{ci.itemName}</td>
                        <td className="p-2.5 text-xs text-right">{ci.quantity}</td>
                        {Array.from(allVendorNames).map(name => {
                          const vq = ci.vendorQuotes?.find((v: any) => v.vendorName === name);
                          if (!vq) return <td key={name} className="p-2.5 text-xs text-right text-muted-foreground">--</td>;
                          const bg = vq.rank === 1 ? "bg-green-50 text-green-800 font-bold" : vq.rank === 2 ? "bg-yellow-50 text-yellow-800" : "bg-red-50 text-red-700";
                          return <td key={name} className={`p-2.5 text-xs text-right ${bg}`}>Rs {vq.quotedRate?.toFixed(2)} <span className="text-[9px] opacity-70">({vq.rankLabel})</span></td>;
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {cs.l1_vendor_id && (
              <p className="text-xs text-green-700 mt-2 font-medium">Overall L1 Vendor: {(rfqDetail.responses || []).find((r: any) => r.vendor_id === cs.l1_vendor_id)?.vendor_name || `Vendor #${cs.l1_vendor_id}`}</p>
            )}
          </div>
        )}
      </div>
    );
  }

  if (view === "rfq-list") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Button variant="ghost" size="sm" onClick={() => setView("contracts")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
            <h2 className="text-lg font-semibold">RFQ / Tender Management</h2>
          </div>
          <Button size="sm" onClick={() => setView("rfq-create")}><Plus className="h-4 w-4 mr-1" />New RFQ</Button>
        </div>
        {rfqs.length === 0 ? (
          <div className="border rounded-lg p-12 text-center text-muted-foreground text-sm">No RFQs created yet</div>
        ) : (
          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                <th className="p-2.5">RFQ #</th><th className="p-2.5">Title</th><th className="p-2.5">Status</th>
                <th className="p-2.5 text-right">Items</th><th className="p-2.5 text-right">Responses</th><th className="p-2.5">Deadline</th><th className="p-2.5">Created</th>
              </tr></thead>
              <tbody>
                {rfqs.map((q: any) => (
                  <tr key={q.id} className="border-b last:border-0 hover:bg-muted/20 cursor-pointer" onClick={() => loadRfqDetail(q.id)}>
                    <td className="p-2.5 text-xs font-mono font-medium text-primary">{q.rfq_number}</td>
                    <td className="p-2.5 text-xs">{q.title}</td>
                    <td className="p-2.5"><StatusBadge status={q.status} /></td>
                    <td className="p-2.5 text-xs text-right">{(typeof q.items === "string" ? JSON.parse(q.items) : q.items || []).length}</td>
                    <td className="p-2.5 text-xs text-right">{q.submitted_count || 0}/{q.response_count || 0}</td>
                    <td className="p-2.5 text-xs">{q.submission_deadline || "--"}</td>
                    <td className="p-2.5 text-xs text-muted-foreground">{new Date(q.created_at).toLocaleDateString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">Rate Contracts & Procurement</h2>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => setShowReport(!showReport)}><BarChart3 className="h-3.5 w-3.5 mr-1" />Rate Report</Button>
          <Button variant="outline" size="sm" onClick={() => setView("rfq-list")}><FileText className="h-3.5 w-3.5 mr-1" />RFQ / Tenders</Button>
          <Button size="sm" onClick={() => setView("contract-create")}><Plus className="h-4 w-4 mr-1" />New Contract</Button>
        </div>
      </div>

      {expiryAlerts.length > 0 && (
        <div className="border border-amber-300 bg-amber-50 rounded-lg p-3">
          <div className="flex items-center gap-2 mb-2"><AlertTriangle className="h-4 w-4 text-amber-600" /><span className="text-sm font-semibold text-amber-800">Expiry Alerts</span></div>
          <div className="space-y-1">
            {expiryAlerts.map((a: any, i: number) => (
              <p key={i} className="text-xs text-amber-700">{a.contract_number}: {a.vendor_name} -- expires in {a.days_to_expiry} days ({a.valid_to})</p>
            ))}
          </div>
        </div>
      )}

      {showReport && (
        <div className="border rounded-lg p-4">
          <h3 className="text-sm font-semibold mb-3">Item-wise Contracted Rates</h3>
          {rcReport.length === 0 ? <p className="text-sm text-muted-foreground">No active/draft contracts</p> : (
            <div className="overflow-x-auto max-h-[400px]">
              <table className="w-full text-sm">
                <thead className="sticky top-0"><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                  <th className="p-2">Item</th><th className="p-2">Code</th><th className="p-2">Vendor</th><th className="p-2">Contract #</th>
                  <th className="p-2 text-right">Rate</th><th className="p-2 text-right">GST %</th><th className="p-2">Status</th><th className="p-2">Valid Until</th><th className="p-2">Days Left</th>
                </tr></thead>
                <tbody>
                  {rcReport.map((r: any, i: number) => (
                    <tr key={i} className="border-b last:border-0">
                      <td className="p-2 text-xs">{r.item_name}</td>
                      <td className="p-2 text-xs font-mono text-muted-foreground">{r.item_code}</td>
                      <td className="p-2 text-xs">{r.vendor_name}</td>
                      <td className="p-2 text-xs font-mono">{r.contract_number}</td>
                      <td className="p-2 text-xs text-right font-medium">Rs {parseFloat(r.contract_rate).toFixed(2)}</td>
                      <td className="p-2 text-xs text-right">{r.gst_rate}%</td>
                      <td className="p-2"><StatusBadge status={r.status} /></td>
                      <td className="p-2 text-xs">{r.valid_to}</td>
                      <td className="p-2 text-xs"><span className={parseInt(r.days_remaining) <= 30 ? "text-red-600 font-medium" : parseInt(r.days_remaining) <= 90 ? "text-amber-600" : "text-green-600"}>{r.days_remaining}d</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div className="border rounded-lg p-3">
          <p className="text-[10px] text-muted-foreground uppercase tracking-wide">Total Contracts</p>
          <p className="text-2xl font-bold mt-1">{contracts.length}</p>
        </div>
        <div className="border rounded-lg p-3">
          <p className="text-[10px] text-muted-foreground uppercase tracking-wide">Active</p>
          <p className="text-2xl font-bold text-green-700 mt-1">{contracts.filter((c: any) => c.status === "active").length}</p>
        </div>
        <div className="border rounded-lg p-3">
          <p className="text-[10px] text-muted-foreground uppercase tracking-wide">Expiring Soon</p>
          <p className="text-2xl font-bold text-amber-600 mt-1">{expiryAlerts.length}</p>
        </div>
      </div>

      {contracts.length === 0 ? (
        <div className="border rounded-lg p-12 text-center text-muted-foreground text-sm">No rate contracts yet</div>
      ) : (
        <div className="space-y-3">
          {contracts.map((c: any) => {
            const days = daysUntilExpiry(c.validTo);
            const isExpired = days < 0;
            return (
              <div key={c.contractNumber} className={`border rounded-lg p-4 ${isExpired ? "border-red-200 bg-red-50/30" : days <= 30 ? "border-amber-200 bg-amber-50/30" : ""}`}>
                <div className="flex items-start justify-between">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-sm font-semibold">{c.contractNumber}</span>
                      <StatusBadge status={isExpired && c.status === "active" ? "expired" : c.status} />
                      {days > 0 && days <= 30 && <span className="text-[10px] px-1.5 py-0.5 bg-amber-100 text-amber-700 rounded font-medium">{days}d left</span>}
                      {isExpired && <span className="text-[10px] px-1.5 py-0.5 bg-red-100 text-red-700 rounded font-medium">Expired</span>}
                    </div>
                    <p className="text-xs text-muted-foreground mt-0.5">{c.vendorName}{c.title ? ` -- ${c.title}` : ""}</p>
                    <p className="text-[10px] text-muted-foreground">{c.validFrom} to {c.validTo} -- {c.items.length} item{c.items.length !== 1 ? "s" : ""}</p>
                  </div>
                  <div className="flex gap-1">
                    {c.status === "draft" && <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => activateContract(c.contractNumber)}>Activate</Button>}
                    {c.status === "active" && <Button size="sm" variant="outline" className="h-7 text-xs text-red-600 hover:text-red-700" onClick={() => terminateContract(c.contractNumber)}>Terminate</Button>}
                  </div>
                </div>
                <div className="mt-3 border-t pt-2">
                  <table className="w-full text-xs">
                    <thead><tr className="text-muted-foreground">
                      <th className="text-left py-1 font-medium">Item</th><th className="text-left py-1 font-medium">Code</th>
                      <th className="text-right py-1 font-medium">Rate</th><th className="text-right py-1 font-medium">GST</th><th className="text-right py-1 font-medium">Max Qty</th>
                    </tr></thead>
                    <tbody>
                      {c.items.map((it: any) => (
                        <tr key={it.id}>
                          <td className="py-1">{it.itemName}</td>
                          <td className="py-1 font-mono text-muted-foreground">{it.itemCode}</td>
                          <td className="py-1 text-right font-medium">Rs {parseFloat(it.contractRate).toFixed(2)}</td>
                          <td className="py-1 text-right">{it.gstRate}%</td>
                          <td className="py-1 text-right">{it.maxOrderQty || "--"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ConsignmentTab() {
  const qc = useQueryClient();
  const [view, setView] = useState<"list" | "create" | "detail" | "receipt" | "consume" | "invoice" | "balance">("list");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<any>(null);
  const [detailTab, setDetailTab] = useState<"items" | "receipts" | "consumption" | "invoices">("items");
  const [statusFilter, setStatusFilter] = useState("all");

  const [agrForm, setAgrForm] = useState({ vendorId: "", startDate: "", endDate: "", billingCycle: "monthly", termsAndConditions: "" });
  const [itemForm, setItemForm] = useState({ itemId: "", agreedRate: "", gstRate: "18", maxConsignmentQty: "" });
  const [receiptItems, setReceiptItems] = useState<{ itemId: number; itemName: string; batchNo: string; expiryDate: string; qty: string }[]>([]);
  const [receiptRemarks, setReceiptRemarks] = useState("");
  const [consumeItems, setConsumeItems] = useState<{ itemId: number; itemName: string; qty: string; available: number }[]>([]);
  const [consumeForm, setConsumeForm] = useState({ patientName: "", patientId: "", consumedBy: "admin", remarks: "" });
  const [invoiceForm, setInvoiceForm] = useState({ periodFrom: "", periodTo: "" });

  const { data: stats } = useFetch<any>(["consignment-stats"], "/inventory/consignment/agreements/stats");
  const { data: agreements, refetch } = useFetch<any[]>(["consignment-agreements", statusFilter], `/inventory/consignment/agreements?status=${statusFilter}`);
  const { data: vendors } = useFetch<any[]>(["vendors-list"], "/inventory/vendors?limit=999");
  const { data: items } = useFetch<any[]>(["items-list"], "/inventory/items?limit=999");
  const { data: stockBalance, refetch: refetchBalance } = useFetch<any[]>(["consignment-balance"], "/inventory/consignment/stock-balance");

  const loadDetail = async (id: number) => {
    const r = await authFetch(`${API}/inventory/consignment/agreements/${id}`);
    if (r.ok) { const d = await r.json(); setDetail(d); setSelectedId(id); setView("detail"); setDetailTab("items"); }
  };

  const createAgreement = async () => {
    const r = await authFetch(`${API}/inventory/consignment/agreements`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        vendorId: parseInt(agrForm.vendorId),
        startDate: agrForm.startDate,
        endDate: agrForm.endDate,
        billingCycle: agrForm.billingCycle,
        termsAndConditions: agrForm.termsAndConditions || undefined,
      }),
    });
    if (!r.ok) { alert("Error creating agreement"); return; }
    const d = await r.json();
    alert(`Agreement created: ${d.agreement.agreement_number}`);
    refetch(); qc.invalidateQueries({ queryKey: ["consignment-stats"] });
    setView("list");
    setAgrForm({ vendorId: "", startDate: "", endDate: "", billingCycle: "monthly", termsAndConditions: "" });
  };

  const addItemToAgreement = async () => {
    if (!selectedId || !itemForm.itemId) return;
    const r = await authFetch(`${API}/inventory/consignment/items`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agreementId: selectedId,
        items: [{ itemId: parseInt(itemForm.itemId), agreedRate: parseFloat(itemForm.agreedRate) || 0, gstRate: parseFloat(itemForm.gstRate) || 0, maxConsignmentQty: parseInt(itemForm.maxConsignmentQty) || 0 }],
      }),
    });
    if (!r.ok) { alert("Error"); return; }
    setItemForm({ itemId: "", agreedRate: "", gstRate: "18", maxConsignmentQty: "" });
    loadDetail(selectedId);
  };

  const removeItem = async (ciId: number) => {
    if (!confirm("Remove this item from the agreement?")) return;
    const r = await authFetch(`${API}/inventory/consignment/items/${ciId}`, { method: "DELETE" });
    if (!r.ok) { const d = await r.json().catch(() => ({})); alert(d.error || "Error"); return; }
    if (selectedId) loadDetail(selectedId);
  };

  const startReceipt = () => {
    if (!detail) return;
    setReceiptItems((detail.items || []).map((i: any) => ({
      itemId: i.item_id, itemName: i.item_name, batchNo: "", expiryDate: "", qty: "",
    })));
    setReceiptRemarks("");
    setView("receipt");
  };

  const submitReceipt = async () => {
    if (!selectedId) return;
    const validItems = receiptItems.filter(i => parseInt(i.qty) > 0);
    if (validItems.length === 0) { alert("Enter quantities for at least one item"); return; }
    const r = await authFetch(`${API}/inventory/consignment/receipts`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agreementId: selectedId,
        items: validItems.map(i => ({ itemId: i.itemId, batchNo: i.batchNo || undefined, expiryDate: i.expiryDate || undefined, qty: parseInt(i.qty) })),
        remarks: receiptRemarks || undefined,
        receivedBy: "admin",
      }),
    });
    if (!r.ok) { alert("Error recording receipt"); return; }
    alert("Consignment receipt recorded");
    loadDetail(selectedId); refetch(); refetchBalance(); qc.invalidateQueries({ queryKey: ["consignment-stats"] });
  };

  const startConsume = () => {
    if (!detail) return;
    setConsumeItems((detail.items || []).filter((i: any) => i.current_consignment_qty > 0).map((i: any) => ({
      itemId: i.item_id, itemName: i.item_name, qty: "", available: i.current_consignment_qty,
    })));
    setConsumeForm({ patientName: "", patientId: "", consumedBy: "admin", remarks: "" });
    setView("consume");
  };

  const submitConsumption = async () => {
    if (!selectedId) return;
    const validItems = consumeItems.filter(i => parseInt(i.qty) > 0);
    if (validItems.length === 0) { alert("Enter quantities for at least one item"); return; }
    for (const item of validItems) {
      if (parseInt(item.qty) > item.available) { alert(`Cannot consume more than available (${item.available}) for ${item.itemName}`); return; }
    }
    const r = await authFetch(`${API}/inventory/consignment/consumption`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agreementId: selectedId,
        items: validItems.map(i => ({ itemId: i.itemId, qty: parseInt(i.qty) })),
        patientName: consumeForm.patientName || undefined,
        patientId: consumeForm.patientId || undefined,
        consumedBy: consumeForm.consumedBy || "admin",
        remarks: consumeForm.remarks || undefined,
      }),
    });
    if (!r.ok) { const d = await r.json().catch(() => ({})); alert(d.error || "Error"); return; }
    alert("Consumption recorded");
    loadDetail(selectedId); refetch(); refetchBalance(); qc.invalidateQueries({ queryKey: ["consignment-stats"] });
  };

  const generateInvoice = async () => {
    if (!selectedId || !invoiceForm.periodFrom || !invoiceForm.periodTo) { alert("Select period"); return; }
    const r = await authFetch(`${API}/inventory/consignment/invoices/generate`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agreementId: selectedId, periodFrom: invoiceForm.periodFrom, periodTo: invoiceForm.periodTo }),
    });
    if (!r.ok) { const d = await r.json().catch(() => ({})); alert(d.error || "Error"); return; }
    const d = await r.json();
    alert(`Invoice generated: ${d.invoice.invoice_number} | Total: ${fmtCurrency(d.invoice.grand_total)}`);
    setInvoiceForm({ periodFrom: "", periodTo: "" });
    loadDetail(selectedId); qc.invalidateQueries({ queryKey: ["consignment-stats"] });
  };

  const updateInvoiceStatus = async (invId: number, status: string) => {
    const r = await authFetch(`${API}/inventory/consignment/invoices/${invId}`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    });
    if (!r.ok) { alert("Error"); return; }
    if (selectedId) loadDetail(selectedId);
    qc.invalidateQueries({ queryKey: ["consignment-stats"] });
  };

  const closeAgreement = async (id: number) => {
    if (!confirm("Close this agreement? No more receipts or consumption will be allowed.")) return;
    const r = await authFetch(`${API}/inventory/consignment/agreements/${id}`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "closed" }),
    });
    if (!r.ok) { alert("Error"); return; }
    loadDetail(id); refetch(); qc.invalidateQueries({ queryKey: ["consignment-stats"] });
  };

  const invoiceStatusColor: Record<string, string> = { draft: "bg-amber-100 text-amber-700", sent: "bg-blue-100 text-blue-700", paid: "bg-green-100 text-green-700" };

  if (view === "create") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("list")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">New Consignment Agreement</h2>
        </div>
        <div className="border rounded-lg p-4 space-y-4 max-w-2xl">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">Vendor *</Label>
              <Select value={agrForm.vendorId} onValueChange={v => setAgrForm(f => ({ ...f, vendorId: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select vendor" /></SelectTrigger>
                <SelectContent>
                  {(Array.isArray(vendors) ? vendors : (vendors as any)?.vendors || []).map((v: any) => (
                    <SelectItem key={v.id} value={String(v.id)}>{v.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Billing Cycle</Label>
              <Select value={agrForm.billingCycle} onValueChange={v => setAgrForm(f => ({ ...f, billingCycle: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="on_consumption">On Consumption</SelectItem>
                  <SelectItem value="weekly">Weekly</SelectItem>
                  <SelectItem value="monthly">Monthly</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div><Label className="text-xs">Start Date *</Label><Input type="date" className="h-8 text-xs" value={agrForm.startDate} onChange={e => setAgrForm(f => ({ ...f, startDate: e.target.value }))} /></div>
            <div><Label className="text-xs">End Date *</Label><Input type="date" className="h-8 text-xs" value={agrForm.endDate} onChange={e => setAgrForm(f => ({ ...f, endDate: e.target.value }))} /></div>
            <div className="col-span-2"><Label className="text-xs">Terms & Conditions</Label><Textarea className="text-xs" rows={2} value={agrForm.termsAndConditions} onChange={e => setAgrForm(f => ({ ...f, termsAndConditions: e.target.value }))} /></div>
          </div>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={() => setView("list")}>Cancel</Button>
            <Button size="sm" onClick={createAgreement} disabled={!agrForm.vendorId || !agrForm.startDate || !agrForm.endDate}>Create Agreement</Button>
          </div>
        </div>
      </div>
    );
  }

  if (view === "receipt" && detail) {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("detail")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <div>
            <h2 className="text-lg font-semibold">Record Consignment Receipt</h2>
            <p className="text-xs text-muted-foreground">{detail.agreement_number} | {detail.vendor_name}</p>
          </div>
        </div>
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-gray-50">
              <tr>
                <th className="text-left px-3 py-2 font-medium">Item</th>
                <th className="text-left px-3 py-2 font-medium w-32">Batch No</th>
                <th className="text-left px-3 py-2 font-medium w-32">Expiry Date</th>
                <th className="text-right px-3 py-2 font-medium w-24">Quantity</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {receiptItems.map((item, idx) => (
                <tr key={item.itemId}>
                  <td className="px-3 py-2">{item.itemName}</td>
                  <td className="px-3 py-2"><Input className="h-7 text-xs" value={item.batchNo} onChange={e => { const n = [...receiptItems]; n[idx].batchNo = e.target.value; setReceiptItems(n); }} /></td>
                  <td className="px-3 py-2"><Input type="date" className="h-7 text-xs" value={item.expiryDate} onChange={e => { const n = [...receiptItems]; n[idx].expiryDate = e.target.value; setReceiptItems(n); }} /></td>
                  <td className="px-3 py-2"><Input type="number" className="h-7 text-xs text-right" value={item.qty} onChange={e => { const n = [...receiptItems]; n[idx].qty = e.target.value; setReceiptItems(n); }} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div><Label className="text-xs">Remarks</Label><Input className="h-8 text-xs max-w-md" value={receiptRemarks} onChange={e => setReceiptRemarks(e.target.value)} /></div>
        <div className="flex gap-2">
          <Button size="sm" onClick={submitReceipt}>Record Receipt</Button>
          <Button size="sm" variant="outline" onClick={() => setView("detail")}>Cancel</Button>
        </div>
      </div>
    );
  }

  if (view === "consume" && detail) {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("detail")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <div>
            <h2 className="text-lg font-semibold">Record Consumption</h2>
            <p className="text-xs text-muted-foreground">{detail.agreement_number} | {detail.vendor_name}</p>
          </div>
        </div>
        <div className="grid grid-cols-3 gap-3 max-w-xl">
          <div><Label className="text-xs">Patient Name</Label><Input className="h-8 text-xs" value={consumeForm.patientName} onChange={e => setConsumeForm(f => ({ ...f, patientName: e.target.value }))} /></div>
          <div><Label className="text-xs">Patient ID</Label><Input className="h-8 text-xs" value={consumeForm.patientId} onChange={e => setConsumeForm(f => ({ ...f, patientId: e.target.value }))} /></div>
          <div><Label className="text-xs">Consumed By</Label><Input className="h-8 text-xs" value={consumeForm.consumedBy} onChange={e => setConsumeForm(f => ({ ...f, consumedBy: e.target.value }))} /></div>
        </div>
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-gray-50">
              <tr>
                <th className="text-left px-3 py-2 font-medium">Item</th>
                <th className="text-right px-3 py-2 font-medium">Available</th>
                <th className="text-right px-3 py-2 font-medium w-24">Consume Qty</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {consumeItems.map((item, idx) => (
                <tr key={item.itemId}>
                  <td className="px-3 py-2">{item.itemName}</td>
                  <td className="px-3 py-2 text-right font-medium">{item.available}</td>
                  <td className="px-3 py-2"><Input type="number" className="h-7 text-xs text-right" value={item.qty} onChange={e => { const n = [...consumeItems]; n[idx].qty = e.target.value; setConsumeItems(n); }} max={item.available} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div><Label className="text-xs">Remarks</Label><Input className="h-8 text-xs max-w-md" value={consumeForm.remarks} onChange={e => setConsumeForm(f => ({ ...f, remarks: e.target.value }))} /></div>
        <div className="flex gap-2">
          <Button size="sm" onClick={submitConsumption}>Record Consumption</Button>
          <Button size="sm" variant="outline" onClick={() => setView("detail")}>Cancel</Button>
        </div>
      </div>
    );
  }

  if (view === "invoice" && detail) {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => { setView("detail"); setDetailTab("invoices"); }}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <div>
            <h2 className="text-lg font-semibold">Generate Consignment Invoice</h2>
            <p className="text-xs text-muted-foreground">{detail.agreement_number} | {detail.vendor_name} | Billing: {detail.billing_cycle?.replace(/_/g, " ")}</p>
          </div>
        </div>
        <div className="border rounded-lg p-4 max-w-lg space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div><Label className="text-xs">Period From *</Label><Input type="date" className="h-8 text-xs" value={invoiceForm.periodFrom} onChange={e => setInvoiceForm(f => ({ ...f, periodFrom: e.target.value }))} /></div>
            <div><Label className="text-xs">Period To *</Label><Input type="date" className="h-8 text-xs" value={invoiceForm.periodTo} onChange={e => setInvoiceForm(f => ({ ...f, periodTo: e.target.value }))} /></div>
          </div>
          <p className="text-xs text-muted-foreground">The invoice will aggregate all consumption within this period and calculate amounts based on agreed rates.</p>
          <div className="flex gap-2">
            <Button size="sm" onClick={generateInvoice} disabled={!invoiceForm.periodFrom || !invoiceForm.periodTo}>Generate Invoice</Button>
            <Button size="sm" variant="outline" onClick={() => { setView("detail"); setDetailTab("invoices"); }}>Cancel</Button>
          </div>
        </div>
      </div>
    );
  }

  if (view === "balance") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("list")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">Consignment Stock Balance</h2>
        </div>
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-gray-50">
              <tr>
                <th className="text-left px-3 py-2 font-medium">Vendor</th>
                <th className="text-left px-3 py-2 font-medium">Agreement</th>
                <th className="text-left px-3 py-2 font-medium">Item</th>
                <th className="text-left px-3 py-2 font-medium">Code</th>
                <th className="text-right px-3 py-2 font-medium">Qty On Hand</th>
                <th className="text-right px-3 py-2 font-medium">Max Qty</th>
                <th className="text-right px-3 py-2 font-medium">Rate</th>
                <th className="text-right px-3 py-2 font-medium">Stock Value</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {(stockBalance || []).map((sb: any, i: number) => (
                <tr key={i} className="hover:bg-gray-50">
                  <td className="px-3 py-2">{sb.vendor_name}</td>
                  <td className="px-3 py-2 font-mono text-[10px]">{sb.agreement_number}</td>
                  <td className="px-3 py-2">{sb.item_name}</td>
                  <td className="px-3 py-2 font-mono">{sb.item_code}</td>
                  <td className="px-3 py-2 text-right font-medium">{sb.current_consignment_qty}</td>
                  <td className="px-3 py-2 text-right text-muted-foreground">{sb.max_consignment_qty}</td>
                  <td className="px-3 py-2 text-right">{fmtCurrency(sb.agreed_rate)}</td>
                  <td className="px-3 py-2 text-right font-medium">{fmtCurrency(sb.stock_value)}</td>
                </tr>
              ))}
              {(stockBalance || []).length === 0 && (
                <tr><td colSpan={8} className="px-3 py-8 text-center text-muted-foreground">No consignment stock on hand</td></tr>
              )}
            </tbody>
            {(stockBalance || []).length > 0 && (
              <tfoot className="bg-gray-50 border-t">
                <tr>
                  <td colSpan={7} className="px-3 py-2 text-right font-medium">Total Consignment Value:</td>
                  <td className="px-3 py-2 text-right font-semibold">{fmtCurrency((stockBalance || []).reduce((s: number, r: any) => s + parseFloat(r.stock_value || 0), 0))}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    );
  }

  if (view === "detail" && detail) {
    const subTabs = [
      { value: "items", label: `Items (${(detail.items || []).length})`, icon: <Box className="h-3.5 w-3.5 mr-1" /> },
      { value: "receipts", label: `Receipts (${(detail.receipts || []).length})`, icon: <ReceiptText className="h-3.5 w-3.5 mr-1" /> },
      { value: "consumption", label: `Consumption (${(detail.consumption || []).length})`, icon: <TrendingDown className="h-3.5 w-3.5 mr-1" /> },
      { value: "invoices", label: `Invoices (${(detail.invoices || []).length})`, icon: <FileText className="h-3.5 w-3.5 mr-1" /> },
    ];
    const totalStockValue = (detail.items || []).reduce((s: number, i: any) => s + i.current_consignment_qty * parseFloat(i.agreed_rate), 0);
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Button size="sm" variant="ghost" onClick={() => { setView("list"); setDetail(null); }}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-semibold">{detail.agreement_number}</h2>
                <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${detail.status === "active" ? "bg-green-100 text-green-700" : "bg-gray-100 text-gray-500"}`}>{detail.status}</span>
              </div>
              <p className="text-xs text-muted-foreground">{detail.vendor_name} | {detail.billing_cycle?.replace(/_/g, " ")} billing | {new Date(detail.start_date).toLocaleDateString()} - {new Date(detail.end_date).toLocaleDateString()}</p>
            </div>
          </div>
          <div className="flex gap-2">
            {detail.status === "active" && (
              <>
                <Button size="sm" variant="outline" onClick={startReceipt}><ReceiptText className="h-3.5 w-3.5 mr-1" />Record Receipt</Button>
                <Button size="sm" variant="outline" onClick={startConsume}><TrendingDown className="h-3.5 w-3.5 mr-1" />Record Consumption</Button>
                <Button size="sm" variant="outline" onClick={() => { setView("invoice"); }}><FileText className="h-3.5 w-3.5 mr-1" />Generate Invoice</Button>
                <Button size="sm" variant="outline" className="text-red-600" onClick={() => closeAgreement(detail.id)}>Close Agreement</Button>
              </>
            )}
          </div>
        </div>

        <div className="grid grid-cols-3 gap-3">
          <StatCard label="Items in Agreement" value={(detail.items || []).length} icon={<Box className="h-4 w-4 text-blue-500" />} />
          <StatCard label="Consignment Stock Value" value={fmtCurrency(totalStockValue)} icon={<IndianRupee className="h-4 w-4 text-green-600" />} />
          <StatCard label="Invoices Generated" value={(detail.invoices || []).length} icon={<FileText className="h-4 w-4 text-violet-500" />} />
        </div>

        <div className="flex gap-1 border-b">
          {subTabs.map(t => (
            <button key={t.value} onClick={() => setDetailTab(t.value as any)}
              className={`flex items-center px-3 py-2 text-xs font-medium border-b-2 transition-colors ${detailTab === t.value ? "border-black text-black" : "border-transparent text-muted-foreground hover:text-black"}`}>
              {t.icon}{t.label}
            </button>
          ))}
        </div>

        {detailTab === "items" && (
          <div className="space-y-3">
            {detail.status === "active" && (
              <div className="border rounded-lg p-3 bg-gray-50">
                <h3 className="text-xs font-semibold mb-2">Add Item to Agreement</h3>
                <div className="flex gap-2 items-end">
                  <div className="flex-1">
                    <Label className="text-xs">Item</Label>
                    <Select value={itemForm.itemId} onValueChange={v => setItemForm(f => ({ ...f, itemId: v }))}>
                      <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select item" /></SelectTrigger>
                      <SelectContent>
                        {(Array.isArray(items) ? items : (items as any)?.items || []).map((i: any) => (
                          <SelectItem key={i.id} value={String(i.id)}>{i.name} ({i.item_code})</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="w-28"><Label className="text-xs">Rate</Label><Input type="number" className="h-8 text-xs" value={itemForm.agreedRate} onChange={e => setItemForm(f => ({ ...f, agreedRate: e.target.value }))} /></div>
                  <div className="w-20"><Label className="text-xs">GST %</Label><Input type="number" className="h-8 text-xs" value={itemForm.gstRate} onChange={e => setItemForm(f => ({ ...f, gstRate: e.target.value }))} /></div>
                  <div className="w-24"><Label className="text-xs">Max Qty</Label><Input type="number" className="h-8 text-xs" value={itemForm.maxConsignmentQty} onChange={e => setItemForm(f => ({ ...f, maxConsignmentQty: e.target.value }))} /></div>
                  <Button size="sm" onClick={addItemToAgreement} disabled={!itemForm.itemId}><Plus className="h-3.5 w-3.5" /></Button>
                </div>
              </div>
            )}
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-xs">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="text-left px-3 py-2 font-medium">Item</th>
                    <th className="text-left px-3 py-2 font-medium">Code</th>
                    <th className="text-right px-3 py-2 font-medium">Agreed Rate</th>
                    <th className="text-right px-3 py-2 font-medium">GST %</th>
                    <th className="text-right px-3 py-2 font-medium">On Hand</th>
                    <th className="text-right px-3 py-2 font-medium">Max Qty</th>
                    <th className="text-right px-3 py-2 font-medium">Stock Value</th>
                    {detail.status === "active" && <th className="px-3 py-2"></th>}
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {(detail.items || []).map((ci: any) => (
                    <tr key={ci.id} className="hover:bg-gray-50">
                      <td className="px-3 py-2">{ci.item_name}</td>
                      <td className="px-3 py-2 font-mono">{ci.item_code}</td>
                      <td className="px-3 py-2 text-right">{fmtCurrency(ci.agreed_rate)}</td>
                      <td className="px-3 py-2 text-right">{parseFloat(ci.gst_rate)}%</td>
                      <td className="px-3 py-2 text-right font-medium">{ci.current_consignment_qty}</td>
                      <td className="px-3 py-2 text-right text-muted-foreground">{ci.max_consignment_qty}</td>
                      <td className="px-3 py-2 text-right font-medium">{fmtCurrency(ci.current_consignment_qty * parseFloat(ci.agreed_rate))}</td>
                      {detail.status === "active" && (
                        <td className="px-3 py-2">
                          <Button size="sm" variant="ghost" className="h-6 text-[10px] text-red-600" onClick={() => removeItem(ci.id)}><X className="h-3 w-3" /></Button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {detailTab === "receipts" && (
          <div className="space-y-2">
            {(detail.receipts || []).length === 0 ? (
              <div className="text-center py-8 text-muted-foreground text-sm">No receipts recorded</div>
            ) : (detail.receipts || []).map((r: any) => {
              const ritems = typeof r.items === "string" ? JSON.parse(r.items) : r.items;
              return (
                <div key={r.id} className="border rounded-lg p-3">
                  <div className="flex items-center justify-between mb-1">
                    <div className="flex items-center gap-3">
                      <span className="text-xs font-semibold">Receipt #{r.id}</span>
                      <span className="text-xs text-muted-foreground">{new Date(r.received_date).toLocaleDateString()}</span>
                      {r.grn_reference && <span className="text-[10px] font-mono bg-gray-100 px-1.5 py-0.5 rounded">{r.grn_reference}</span>}
                    </div>
                    <span className="text-xs text-muted-foreground">{r.received_by || "N/A"}</span>
                  </div>
                  <div className="flex gap-3 flex-wrap">
                    {ritems.map((it: any, idx: number) => {
                      const itemName = (detail.items || []).find((ci: any) => ci.item_id === it.itemId)?.item_name || `Item #${it.itemId}`;
                      return (
                        <span key={idx} className="text-[10px] bg-blue-50 text-blue-700 px-2 py-0.5 rounded">
                          {itemName}: {it.qty} {it.batchNo ? `(${it.batchNo})` : ""}
                        </span>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {detailTab === "consumption" && (
          <div className="space-y-2">
            {(detail.consumption || []).length === 0 ? (
              <div className="text-center py-8 text-muted-foreground text-sm">No consumption recorded</div>
            ) : (detail.consumption || []).map((c: any) => {
              const citems = typeof c.items === "string" ? JSON.parse(c.items) : c.items;
              return (
                <div key={c.id} className="border rounded-lg p-3">
                  <div className="flex items-center justify-between mb-1">
                    <div className="flex items-center gap-3">
                      <span className="text-xs font-semibold">{new Date(c.consumed_date).toLocaleDateString()}</span>
                      {c.patient_name && <span className="text-xs">Patient: {c.patient_name}</span>}
                      {c.patient_id && <span className="text-[10px] text-muted-foreground">(ID: {c.patient_id})</span>}
                    </div>
                    <span className="text-xs text-muted-foreground">{c.consumed_by || "N/A"}</span>
                  </div>
                  <div className="flex gap-3 flex-wrap">
                    {citems.map((it: any, idx: number) => {
                      const itemName = (detail.items || []).find((ci: any) => ci.item_id === it.itemId)?.item_name || `Item #${it.itemId}`;
                      return (
                        <span key={idx} className="text-[10px] bg-amber-50 text-amber-700 px-2 py-0.5 rounded">
                          {itemName}: {it.qty} consumed
                        </span>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {detailTab === "invoices" && (
          <div className="space-y-2">
            {(detail.invoices || []).length === 0 ? (
              <div className="text-center py-8 text-muted-foreground text-sm">No invoices generated</div>
            ) : (detail.invoices || []).map((inv: any) => {
              const iitems = typeof inv.items === "string" ? JSON.parse(inv.items) : inv.items;
              return (
                <div key={inv.id} className="border rounded-lg p-3">
                  <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center gap-3">
                      <span className="text-sm font-semibold">{inv.invoice_number}</span>
                      <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${invoiceStatusColor[inv.status] || ""}`}>{inv.status}</span>
                      <span className="text-xs text-muted-foreground">
                        {new Date(inv.invoice_period_from).toLocaleDateString()} - {new Date(inv.invoice_period_to).toLocaleDateString()}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold">{fmtCurrency(inv.grand_total)}</span>
                      {inv.status === "draft" && <Button size="sm" variant="outline" className="h-6 text-[10px]" onClick={() => updateInvoiceStatus(inv.id, "sent")}>Mark Sent</Button>}
                      {inv.status === "sent" && <Button size="sm" variant="outline" className="h-6 text-[10px]" onClick={() => updateInvoiceStatus(inv.id, "paid")}>Mark Paid</Button>}
                    </div>
                  </div>
                  <div className="border rounded overflow-hidden">
                    <table className="w-full text-[10px]">
                      <thead className="bg-gray-50">
                        <tr>
                          <th className="text-left px-2 py-1 font-medium">Item</th>
                          <th className="text-right px-2 py-1 font-medium">Qty</th>
                          <th className="text-right px-2 py-1 font-medium">Rate</th>
                          <th className="text-right px-2 py-1 font-medium">Amount</th>
                          <th className="text-right px-2 py-1 font-medium">GST</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {iitems.map((it: any, idx: number) => (
                          <tr key={idx}>
                            <td className="px-2 py-1">{it.itemName}</td>
                            <td className="px-2 py-1 text-right">{it.consumedQty}</td>
                            <td className="px-2 py-1 text-right">{fmtCurrency(it.rate)}</td>
                            <td className="px-2 py-1 text-right">{fmtCurrency(it.amount)}</td>
                            <td className="px-2 py-1 text-right">{fmtCurrency(it.gstAmount)}</td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot className="bg-gray-50 border-t">
                        <tr>
                          <td colSpan={3} className="px-2 py-1 text-right font-medium">Subtotal / GST / Grand Total:</td>
                          <td className="px-2 py-1 text-right font-medium">{fmtCurrency(inv.total_amount)}</td>
                          <td className="px-2 py-1 text-right font-medium">{fmtCurrency(inv.gst_amount)}</td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">Consignment Stock Management</h2>
          <p className="text-xs text-muted-foreground">Manage vendor-owned consignment stock, consumption tracking, and billing</p>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => setView("balance")}><BookOpen className="h-3.5 w-3.5 mr-1" />Stock Balance</Button>
          <Button size="sm" onClick={() => setView("create")}><Plus className="h-3.5 w-3.5 mr-1" />New Agreement</Button>
        </div>
      </div>

      {stats && (
        <div className="grid grid-cols-4 gap-3">
          <StatCard label="Active Agreements" value={stats.active_agreements} icon={<Handshake className="h-4 w-4 text-blue-500" />} />
          <StatCard label="Active Vendors" value={stats.active_vendors} icon={<Truck className="h-4 w-4 text-violet-500" />} />
          <StatCard label="Consignment Stock Value" value={fmtCurrency(stats.total_consignment_value)} icon={<IndianRupee className="h-4 w-4 text-green-600" />} />
          <StatCard label="Pending Invoices" value={`${stats.pending_invoices} (${fmtCurrency(stats.pending_invoice_value)})`} icon={<FileText className="h-4 w-4 text-amber-500" />} variant={parseInt(stats.pending_invoices) > 0 ? "warning" : ""} />
        </div>
      )}

      <div className="flex items-center gap-3">
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-36 h-9 text-xs"><SelectValue placeholder="Status" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Status</SelectItem>
            <SelectItem value="active">Active</SelectItem>
            <SelectItem value="closed">Closed</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-xs">
          <thead className="bg-gray-50">
            <tr>
              <th className="text-left px-3 py-2 font-medium">Agreement #</th>
              <th className="text-left px-3 py-2 font-medium">Vendor</th>
              <th className="text-left px-3 py-2 font-medium">Billing Cycle</th>
              <th className="text-left px-3 py-2 font-medium">Period</th>
              <th className="text-right px-3 py-2 font-medium">Items</th>
              <th className="text-right px-3 py-2 font-medium">Stock Value</th>
              <th className="text-center px-3 py-2 font-medium">Status</th>
              <th className="px-3 py-2"></th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {(agreements || []).map((a: any) => (
              <tr key={a.id} className="hover:bg-gray-50 cursor-pointer" onClick={() => loadDetail(a.id)}>
                <td className="px-3 py-2 font-mono font-medium">{a.agreement_number}</td>
                <td className="px-3 py-2">{a.vendor_name}</td>
                <td className="px-3 py-2">{(a.billing_cycle || "").replace(/_/g, " ")}</td>
                <td className="px-3 py-2 text-muted-foreground">{new Date(a.start_date).toLocaleDateString()} - {new Date(a.end_date).toLocaleDateString()}</td>
                <td className="px-3 py-2 text-right">{a.item_count}</td>
                <td className="px-3 py-2 text-right font-medium">{fmtCurrency(a.active_stock_value)}</td>
                <td className="px-3 py-2 text-center">
                  <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${a.status === "active" ? "bg-green-100 text-green-700" : "bg-gray-100 text-gray-500"}`}>{a.status}</span>
                </td>
                <td className="px-3 py-2"><ChevronRight className="h-3.5 w-3.5 text-muted-foreground" /></td>
              </tr>
            ))}
            {(agreements || []).length === 0 && (
              <tr><td colSpan={8} className="px-3 py-8 text-center text-muted-foreground">No consignment agreements found</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function DrugRegisterTab() {
  const qc = useQueryClient();
  const [view, setView] = useState<"dashboard" | "licenses" | "classifications" | "register" | "reconciliation" | "cdsco" | "addLicense" | "addEntry" | "narcoticRegister" | "narcoticEntry" | "narcoticCorrection" | "narcoticDestruction" | "narcoticRecon" | "narcoticReconForm" | "varianceAlerts" | "form6" | "form1">("dashboard");
  const [registerItemId, setRegisterItemId] = useState("all");
  const [registerDateFrom, setRegisterDateFrom] = useState("");
  const [registerDateTo, setRegisterDateTo] = useState("");
  const [reconMonth, setReconMonth] = useState(String(new Date().getMonth() + 1));
  const [reconYear, setReconYear] = useState(String(new Date().getFullYear()));
  const [cdscoItemId, setCdscoItemId] = useState("");
  const [cdscoFrom, setCdscoFrom] = useState("");
  const [cdscoTo, setCdscoTo] = useState("");
  const [cdscoData, setCdscoData] = useState<any>(null);
  const [classForm, setClassForm] = useState({ itemId: "", scheduleType: "H" });
  const [licenseForm, setLicenseForm] = useState({ licenseType: "retail_drug", licenseNumber: "", issuedBy: "", issuedDate: "", validUpto: "", remarks: "" });
  const [entryForm, setEntryForm] = useState({
    itemId: "", batchNo: "", transactionType: "receipt", transactionDate: new Date().toISOString().split("T")[0],
    quantity: "", patientName: "", patientId: "", prescriptionNumber: "", doctorName: "", doctorRegNumber: "",
    witnessName: "", remarks: "",
  });

  const [narcItemId, setNarcItemId] = useState("all");
  const [narcDateFrom, setNarcDateFrom] = useState("");
  const [narcDateTo, setNarcDateTo] = useState("");
  const [narcBatchFilter, setNarcBatchFilter] = useState("");
  const [narcEntryForm, setNarcEntryForm] = useState({
    itemId: "", batchNo: "", transactionType: "receipt", transactionDate: new Date().toISOString().split("T")[0],
    quantity: "", patientName: "", patientAge: "", patientId: "", prescriptionNumber: "",
    doctorName: "", doctorRegNumber: "", witnessName: "", witnessDesignation: "", remarks: "",
  });
  const [narcDestructionForm, setNarcDestructionForm] = useState({
    itemId: "", batchNo: "", transactionDate: new Date().toISOString().split("T")[0],
    quantity: "", witnessName: "", destructionWitness1: "", destructionWitness2: "",
    destructionMethod: "", remarks: "",
  });
  const [correctionForm, setCorrectionForm] = useState({
    refId: "", correctionReason: "", countersignedBy: "", correctedQuantity: "",
    transactionType: "receipt", witnessName: "",
  });
  const [reconForm, setReconForm] = useState({
    itemId: "", batchNo: "", reconciliationDate: new Date().toISOString().split("T")[0],
    reconciliationType: "daily", physicalCount: "", witnessName: "", witnessDesignation: "",
    remarks: "",
  });
  const [form6ItemId, setForm6ItemId] = useState("");
  const [form6From, setForm6From] = useState("");
  const [form6To, setForm6To] = useState("");
  const [form1Year, setForm1Year] = useState(String(new Date().getFullYear()));

  const { data: stats } = useFetch<any>(["drug-stats"], "/inventory/drug-licenses/stats");
  const { data: licenses, refetch: refetchLicenses } = useFetch<any[]>(["drug-licenses"], "/inventory/drug-licenses");
  const { data: classifications, refetch: refetchClass } = useFetch<any[]>(["schedule-class"], "/inventory/schedule-classifications");
  const { data: registerItems } = useFetch<any[]>(["register-items"], "/inventory/controlled-register/items");
  const { data: register, refetch: refetchRegister } = useFetch<any[]>(
    ["controlled-register", registerItemId, registerDateFrom, registerDateTo],
    `/inventory/controlled-register?${registerItemId !== "all" ? `itemId=${registerItemId}&` : ""}${registerDateFrom ? `dateFrom=${registerDateFrom}&` : ""}${registerDateTo ? `dateTo=${registerDateTo}` : ""}`
  );
  const { data: items } = useFetch<any[]>(["items-list"], "/inventory/items?limit=999");
  const { data: reconData, refetch: refetchRecon } = useFetch<any>(
    ["recon", reconMonth, reconYear],
    `/inventory/controlled-register/reconciliation?month=${reconMonth}&year=${reconYear}`
  );

  const { data: narcStats } = useAuthFetch<any>(["narc-stats"], "/inventory/narcotic-register/stats");
  const { data: narcItems } = useAuthFetch<any[]>(["narc-items"], "/inventory/narcotic-register/items");
  const { data: narcRegister, refetch: refetchNarcRegister } = useAuthFetch<any[]>(
    ["narc-register", narcItemId, narcDateFrom, narcDateTo, narcBatchFilter],
    `/inventory/narcotic-register?${narcItemId !== "all" ? `itemId=${narcItemId}&` : ""}${narcDateFrom ? `dateFrom=${narcDateFrom}&` : ""}${narcDateTo ? `dateTo=${narcDateTo}&` : ""}${narcBatchFilter ? `batchNo=${narcBatchFilter}` : ""}`
  );
  const { data: narcReconHistory, refetch: refetchNarcRecon } = useAuthFetch<any[]>(["narc-recon"], "/inventory/narcotic-reconciliation");
  const { data: varianceAlerts, refetch: refetchAlerts } = useAuthFetch<any[]>(["variance-alerts"], "/inventory/narcotic-variance-alerts?status=open");

  const createLicense = async () => {
    const r = await authFetch(`${API}/inventory/drug-licenses`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(licenseForm),
    });
    if (!r.ok) { alert("Error creating license"); return; }
    alert("License added successfully");
    refetchLicenses(); qc.invalidateQueries({ queryKey: ["drug-stats"] });
    setView("licenses"); setLicenseForm({ licenseType: "retail_drug", licenseNumber: "", issuedBy: "", issuedDate: "", validUpto: "", remarks: "" });
  };

  const addClassification = async () => {
    if (!classForm.itemId) return;
    const r = await authFetch(`${API}/inventory/schedule-classifications`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ itemId: parseInt(classForm.itemId), scheduleType: classForm.scheduleType }),
    });
    if (!r.ok) { alert("Error"); return; }
    refetchClass(); qc.invalidateQueries({ queryKey: ["drug-stats"] });
    setClassForm({ itemId: "", scheduleType: "H" });
  };

  const removeClassification = async (itemId: number) => {
    if (!confirm("Remove schedule classification for this item?")) return;
    await authFetch(`${API}/inventory/schedule-classifications/${itemId}`, { method: "DELETE" });
    refetchClass(); qc.invalidateQueries({ queryKey: ["drug-stats"] });
  };

  const createEntry = async () => {
    const r = await authFetch(`${API}/inventory/controlled-register`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...entryForm,
        itemId: parseInt(entryForm.itemId),
        quantity: parseFloat(entryForm.quantity) || 0,
      }),
    });
    if (!r.ok) { const d = await r.json().catch(() => ({})); alert(d.error || "Error"); return; }
    const d = await r.json();
    alert(`Entry recorded. New balance: ${d.newBalance}`);
    refetchRegister(); qc.invalidateQueries({ queryKey: ["drug-stats"] }); qc.invalidateQueries({ queryKey: ["register-items"] });
    setView("register");
    setEntryForm({ itemId: "", batchNo: "", transactionType: "receipt", transactionDate: new Date().toISOString().split("T")[0], quantity: "", patientName: "", patientId: "", prescriptionNumber: "", doctorName: "", doctorRegNumber: "", witnessName: "", remarks: "" });
  };

  const fetchCdsco = async () => {
    if (!cdscoItemId) { alert("Select an item"); return; }
    const params = `itemId=${cdscoItemId}${cdscoFrom ? `&dateFrom=${cdscoFrom}` : ""}${cdscoTo ? `&dateTo=${cdscoTo}` : ""}`;
    const r = await authFetch(`${API}/inventory/controlled-register/cdsco-report?${params}`);
    if (!r.ok) { alert("Error"); return; }
    setCdscoData(await r.json());
  };

  const createNarcEntry = async () => {
    const r = await authFetch(`${API}/inventory/narcotic-register`, {
      method: "POST", headers: narcAuthHeaders(),
      body: JSON.stringify({
        ...narcEntryForm,
        itemId: parseInt(narcEntryForm.itemId),
        quantity: parseFloat(narcEntryForm.quantity) || 0,
        patientAge: narcEntryForm.patientAge ? parseInt(narcEntryForm.patientAge) : undefined,
      }),
    });
    if (!r.ok) { const d = await r.json().catch(() => ({})); alert(d.error || "Error"); return; }
    const d = await r.json();
    alert(`Entry recorded. New balance: ${d.newBalance}`);
    refetchNarcRegister(); qc.invalidateQueries({ queryKey: ["narc-stats"] }); qc.invalidateQueries({ queryKey: ["narc-items"] });
    setView("narcoticRegister");
    setNarcEntryForm({ itemId: "", batchNo: "", transactionType: "receipt", transactionDate: new Date().toISOString().split("T")[0], quantity: "", patientName: "", patientAge: "", patientId: "", prescriptionNumber: "", doctorName: "", doctorRegNumber: "", witnessName: "", witnessDesignation: "", remarks: "" });
  };

  const createDestructionEntry = async () => {
    const r = await authFetch(`${API}/inventory/narcotic-register`, {
      method: "POST", headers: narcAuthHeaders(),
      body: JSON.stringify({
        itemId: parseInt(narcDestructionForm.itemId),
        batchNo: narcDestructionForm.batchNo,
        transactionType: "destruction",
        transactionDate: narcDestructionForm.transactionDate,
        quantity: parseFloat(narcDestructionForm.quantity) || 0,
        witnessName: narcDestructionForm.witnessName,
        destructionWitness1: narcDestructionForm.destructionWitness1,
        destructionWitness2: narcDestructionForm.destructionWitness2,
        destructionMethod: narcDestructionForm.destructionMethod,
        remarks: narcDestructionForm.remarks,
      }),
    });
    if (!r.ok) { const d = await r.json().catch(() => ({})); alert(d.error || "Error"); return; }
    alert("Destruction record created successfully");
    refetchNarcRegister(); qc.invalidateQueries({ queryKey: ["narc-stats"] });
    setView("narcoticRegister");
    setNarcDestructionForm({ itemId: "", batchNo: "", transactionDate: new Date().toISOString().split("T")[0], quantity: "", witnessName: "", destructionWitness1: "", destructionWitness2: "", destructionMethod: "", remarks: "" });
  };

  const submitCorrection = async () => {
    if (!correctionForm.refId) { alert("Select an entry to correct"); return; }
    const r = await authFetch(`${API}/inventory/narcotic-register/${correctionForm.refId}/correction`, {
      method: "POST", headers: narcAuthHeaders(),
      body: JSON.stringify({
        correctionReason: correctionForm.correctionReason,
        countersignedBy: correctionForm.countersignedBy,
        correctedQuantity: parseFloat(correctionForm.correctedQuantity) || 0,
        transactionType: correctionForm.transactionType,
        witnessName: correctionForm.witnessName,
      }),
    });
    if (!r.ok) { const d = await r.json().catch(() => ({})); alert(d.error || "Error"); return; }
    alert("Correction entry recorded");
    refetchNarcRegister(); qc.invalidateQueries({ queryKey: ["narc-stats"] });
    setView("narcoticRegister");
    setCorrectionForm({ refId: "", correctionReason: "", countersignedBy: "", correctedQuantity: "", transactionType: "receipt", witnessName: "" });
  };

  const submitReconciliation = async () => {
    const r = await authFetch(`${API}/inventory/narcotic-reconciliation`, {
      method: "POST", headers: narcAuthHeaders(),
      body: JSON.stringify({
        itemId: parseInt(reconForm.itemId),
        batchNo: reconForm.batchNo || undefined,
        reconciliationDate: reconForm.reconciliationDate,
        reconciliationType: reconForm.reconciliationType,
        physicalCount: parseFloat(reconForm.physicalCount) || 0,
        witnessName: reconForm.witnessName,
        witnessDesignation: reconForm.witnessDesignation || undefined,
        remarks: reconForm.remarks || undefined,
      }),
    });
    if (!r.ok) { const d = await r.json().catch(() => ({})); alert(d.error || "Error"); return; }
    const d = await r.json();
    if (d.hasVariance) {
      alert(`Reconciliation recorded. VARIANCE DETECTED: Physical count (${d.reconciliation.physical_count}) differs from system balance (${d.systemBalance}). Variance: ${d.variance}. An alert has been generated.`);
    } else {
      alert("Reconciliation recorded. No variance detected.");
    }
    refetchNarcRecon(); refetchAlerts(); qc.invalidateQueries({ queryKey: ["narc-stats"] });
    setView("narcoticRecon");
    setReconForm({ itemId: "", batchNo: "", reconciliationDate: new Date().toISOString().split("T")[0], reconciliationType: "daily", physicalCount: "", witnessName: "", witnessDesignation: "", remarks: "" });
  };

  const acknowledgeAlert = async (id: number) => {
    const resolution = prompt("Enter resolution notes:");
    if (resolution === null) return;
    const r = await authFetch(`${API}/inventory/narcotic-variance-alerts/${id}/acknowledge`, {
      method: "PUT", headers: narcAuthHeaders(),
      body: JSON.stringify({ resolution }),
    });
    if (r.ok) { refetchAlerts(); qc.invalidateQueries({ queryKey: ["narc-stats"] }); }
  };

  const printForm6 = async () => {
    if (!form6ItemId) { alert("Select an item"); return; }
    const params = `itemId=${form6ItemId}${form6From ? `&dateFrom=${form6From}` : ""}${form6To ? `&dateTo=${form6To}` : ""}&format=pdf`;
    const r = await authFetch(`${API}/inventory/narcotic-register/form6?${params}`, { headers: { Authorization: `Bearer ${localStorage.getItem("hims_access_token") || ""}` } });
    if (!r.ok) { alert("Error generating PDF"); return; }
    const blob = await r.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `NDPS_Form6.pdf`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const printForm1 = async () => {
    const r = await authFetch(`${API}/inventory/narcotic-register/form1?year=${form1Year}&format=pdf`, { headers: { Authorization: `Bearer ${localStorage.getItem("hims_access_token") || ""}` } });
    if (!r.ok) { alert("Error generating PDF"); return; }
    const blob = await r.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `NDPS_Form1_${form1Year}.pdf`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const printRegister = () => {
    if (!register || register.length === 0) { alert("No data to print"); return; }
    const doc = new jsPDF({ orientation: "landscape" });
    doc.setFontSize(14);
    doc.text("NARCOTIC / CONTROLLED SUBSTANCE REGISTER", 148, 12, { align: "center" });
    doc.setFontSize(8);
    doc.text(`(Maintained under Narcotic Drugs and Psychotropic Substances Act, 1985)`, 148, 18, { align: "center" });
    const itemName = register[0]?.item_name || "All Items";
    const schedule = register[0]?.schedule_type || "";
    doc.text(`Item: ${itemName}  |  Schedule: ${schedule}  |  Printed: ${new Date().toLocaleDateString()}`, 148, 24, { align: "center" });
    doc.line(10, 26, 287, 26);

    const tableData = register.map(r => [
      r.id,
      new Date(r.transaction_date).toLocaleDateString(),
      r.batch_no || "--",
      r.transaction_type.toUpperCase(),
      ["receipt", "return"].includes(r.transaction_type) ? String(r.quantity) : "",
      ["issue", "destruction"].includes(r.transaction_type) ? String(r.quantity) : "",
      String(r.balance_after),
      r.prescription_number || "",
      r.doctor_name || "",
      r.patient_name || "",
      r.witness_name || "",
      r.is_correction ? `CORR #${r.correction_ref_id}` : "",
    ]);

    autoTable(doc, {
      startY: 30,
      head: [["S.No", "Date", "Batch", "Type", "Received", "Issued", "Balance", "Rx No.", "Doctor", "Patient", "Witness", "Remarks"]],
      body: tableData,
      theme: "grid",
      styles: { fontSize: 7, cellPadding: 1.5 },
      headStyles: { fillColor: [0, 0, 0], fontSize: 7 },
      columnStyles: {
        0: { cellWidth: 12 }, 1: { cellWidth: 22 }, 2: { cellWidth: 20 }, 3: { cellWidth: 18 },
        4: { cellWidth: 18, halign: "right" }, 5: { cellWidth: 18, halign: "right" }, 6: { cellWidth: 18, halign: "right" },
      },
    });

    const pageCount = (doc as any).internal.getNumberOfPages();
    for (let pg = 1; pg <= pageCount; pg++) {
      doc.setPage(pg);
      doc.setFontSize(7);
      doc.text(`Page ${pg} of ${pageCount}`, 280, 200, { align: "right" });
      doc.text("Signature of Pharmacist: _______________     Countersigned: _______________", 10, 200);
    }
    doc.save(`Narcotic_Register_${itemName.replace(/\s/g, "_")}.pdf`);
  };

  const printCdsco = () => {
    if (!cdscoData) return;
    const doc = new jsPDF({ orientation: "landscape" });
    doc.setFontSize(14);
    doc.text("CDSCO INSPECTION REPORT", 148, 12, { align: "center" });
    doc.setFontSize(9);
    doc.text(`Controlled Substance Transaction History`, 148, 18, { align: "center" });
    doc.setFontSize(8);
    const it = cdscoData.item;
    doc.text(`Item: ${it.name} (${it.item_code})  |  Schedule: ${it.schedule_type || "N/A"}`, 10, 26);
    doc.text(`Period: ${cdscoFrom || "All"} to ${cdscoTo || "Present"}  |  Generated: ${new Date().toLocaleString()}`, 10, 31);
    doc.line(10, 33, 287, 33);

    const rows = (cdscoData.transactions || []).map((t: any) => [
      t.id, new Date(t.transaction_date).toLocaleDateString(), t.batch_no || "--",
      t.transaction_type.toUpperCase(),
      ["receipt", "return"].includes(t.transaction_type) ? String(t.quantity) : "",
      ["issue", "destruction"].includes(t.transaction_type) ? String(t.quantity) : "",
      String(t.balance_after), t.prescription_number || "", t.doctor_name || "",
      t.doctor_reg_number || t.pl_doctor_reg || "", t.patient_name || "", t.witness_name || "",
      t.is_correction ? `CORRECTION: ${t.correction_reason || ""}` : (t.remarks || ""),
    ]);

    autoTable(doc, {
      startY: 36,
      head: [["#", "Date", "Batch", "Type", "Recd", "Issued", "Bal", "Rx No", "Doctor", "Dr. Reg#", "Patient", "Witness", "Remarks"]],
      body: rows,
      theme: "grid",
      styles: { fontSize: 6.5, cellPadding: 1.2 },
      headStyles: { fillColor: [0, 0, 0], fontSize: 6.5 },
    });

    doc.setFontSize(7);
    doc.text("Authorized Signatory: _______________     Date: _______________     Seal:", 10, (doc as any).lastAutoTable.finalY + 15);
    doc.save(`CDSCO_Report_${it.item_code}.pdf`);
  };

  const licenseTypeLabel: Record<string, string> = { retail_drug: "Retail Drug", wholesale_drug: "Wholesale Drug", manufacturing: "Manufacturing", pharmacy: "Pharmacy" };
  const scheduleColor: Record<string, string> = { H: "bg-blue-100 text-blue-700", H1: "bg-indigo-100 text-indigo-700", X: "bg-red-100 text-red-700", G: "bg-green-100 text-green-700", narcotic: "bg-red-200 text-red-800", psychotropic: "bg-violet-100 text-violet-700", OTC: "bg-gray-100 text-gray-600" };
  const isIssue = entryForm.transactionType === "issue" || entryForm.transactionType === "destruction";

  if (view === "addLicense") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("licenses")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">Add Drug License</h2>
        </div>
        <div className="border rounded-lg p-4 space-y-4 max-w-2xl">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">License Type *</Label>
              <Select value={licenseForm.licenseType} onValueChange={v => setLicenseForm(f => ({ ...f, licenseType: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="retail_drug">Retail Drug License</SelectItem>
                  <SelectItem value="wholesale_drug">Wholesale Drug License</SelectItem>
                  <SelectItem value="manufacturing">Manufacturing License</SelectItem>
                  <SelectItem value="pharmacy">Pharmacy License</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div><Label className="text-xs">License Number *</Label><Input className="h-8 text-xs" value={licenseForm.licenseNumber} onChange={e => setLicenseForm(f => ({ ...f, licenseNumber: e.target.value }))} /></div>
            <div><Label className="text-xs">Issued By</Label><Input className="h-8 text-xs" value={licenseForm.issuedBy} onChange={e => setLicenseForm(f => ({ ...f, issuedBy: e.target.value }))} /></div>
            <div><Label className="text-xs">Issued Date</Label><Input type="date" className="h-8 text-xs" value={licenseForm.issuedDate} onChange={e => setLicenseForm(f => ({ ...f, issuedDate: e.target.value }))} /></div>
            <div><Label className="text-xs">Valid Upto *</Label><Input type="date" className="h-8 text-xs" value={licenseForm.validUpto} onChange={e => setLicenseForm(f => ({ ...f, validUpto: e.target.value }))} /></div>
          </div>
          <div><Label className="text-xs">Remarks</Label><Input className="h-8 text-xs" value={licenseForm.remarks} onChange={e => setLicenseForm(f => ({ ...f, remarks: e.target.value }))} /></div>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={() => setView("licenses")}>Cancel</Button>
            <Button size="sm" onClick={createLicense} disabled={!licenseForm.licenseNumber || !licenseForm.validUpto}>Add License</Button>
          </div>
        </div>
      </div>
    );
  }

  if (view === "addEntry") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("register")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">New Register Entry</h2>
        </div>
        <div className="border rounded-lg p-4 space-y-4 max-w-3xl">
          <div className="grid grid-cols-3 gap-3">
            <div>
              <Label className="text-xs">Item *</Label>
              <Select value={entryForm.itemId} onValueChange={v => setEntryForm(f => ({ ...f, itemId: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select controlled item" /></SelectTrigger>
                <SelectContent>
                  {(classifications || []).filter(c => ["X", "narcotic", "psychotropic"].includes(c.schedule_type)).map((c: any) => (
                    <SelectItem key={c.item_id} value={String(c.item_id)}>{c.item_name} ({c.schedule_type})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Transaction Type *</Label>
              <Select value={entryForm.transactionType} onValueChange={v => setEntryForm(f => ({ ...f, transactionType: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="receipt">Receipt</SelectItem>
                  <SelectItem value="issue">Issue</SelectItem>
                  <SelectItem value="return">Return</SelectItem>
                  <SelectItem value="destruction">Destruction</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div><Label className="text-xs">Date *</Label><Input type="date" className="h-8 text-xs" value={entryForm.transactionDate} onChange={e => setEntryForm(f => ({ ...f, transactionDate: e.target.value }))} /></div>
            <div><Label className="text-xs">Batch No</Label><Input className="h-8 text-xs" value={entryForm.batchNo} onChange={e => setEntryForm(f => ({ ...f, batchNo: e.target.value }))} /></div>
            <div><Label className="text-xs">Quantity *</Label><Input type="number" className="h-8 text-xs" value={entryForm.quantity} onChange={e => setEntryForm(f => ({ ...f, quantity: e.target.value }))} /></div>
            <div><Label className="text-xs">Witness Name {isIssue ? "*" : ""}</Label><Input className="h-8 text-xs" value={entryForm.witnessName} onChange={e => setEntryForm(f => ({ ...f, witnessName: e.target.value }))} /></div>
          </div>
          {(entryForm.transactionType === "issue") && (
            <>
              <div className="border-t pt-3">
                <h3 className="text-xs font-semibold mb-2 text-red-700">Prescription Details (mandatory for controlled substance issue)</h3>
                <div className="grid grid-cols-3 gap-3">
                  <div><Label className="text-xs">Prescription No *</Label><Input className="h-8 text-xs" value={entryForm.prescriptionNumber} onChange={e => setEntryForm(f => ({ ...f, prescriptionNumber: e.target.value }))} /></div>
                  <div><Label className="text-xs">Doctor Name *</Label><Input className="h-8 text-xs" value={entryForm.doctorName} onChange={e => setEntryForm(f => ({ ...f, doctorName: e.target.value }))} /></div>
                  <div><Label className="text-xs">Doctor Reg. No</Label><Input className="h-8 text-xs" value={entryForm.doctorRegNumber} onChange={e => setEntryForm(f => ({ ...f, doctorRegNumber: e.target.value }))} /></div>
                  <div><Label className="text-xs">Patient Name *</Label><Input className="h-8 text-xs" value={entryForm.patientName} onChange={e => setEntryForm(f => ({ ...f, patientName: e.target.value }))} /></div>
                  <div><Label className="text-xs">Patient ID</Label><Input className="h-8 text-xs" value={entryForm.patientId} onChange={e => setEntryForm(f => ({ ...f, patientId: e.target.value }))} /></div>
                </div>
              </div>
            </>
          )}
          <div><Label className="text-xs">Remarks</Label><Input className="h-8 text-xs" value={entryForm.remarks} onChange={e => setEntryForm(f => ({ ...f, remarks: e.target.value }))} /></div>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={() => setView("register")}>Cancel</Button>
            <Button size="sm" onClick={createEntry} disabled={!entryForm.itemId || !entryForm.quantity}>Record Entry</Button>
          </div>
        </div>
      </div>
    );
  }

  if (view === "licenses") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Button size="sm" variant="ghost" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
            <h2 className="text-lg font-semibold">Drug Licenses</h2>
          </div>
          <Button size="sm" onClick={() => setView("addLicense")}><Plus className="h-3.5 w-3.5 mr-1" />Add License</Button>
        </div>
        <div className="space-y-2">
          {(licenses || []).map((lic: any) => {
            const days = parseInt(lic.days_until_expiry);
            const expired = days <= 0;
            const expiring = days > 0 && days <= 90;
            return (
              <div key={lic.id} className={`border rounded-lg p-4 ${expired ? "bg-red-50 border-red-300" : expiring ? "bg-amber-50 border-amber-300" : ""}`}>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <span className="text-sm font-semibold">{lic.license_number}</span>
                    <span className="inline-block px-2 py-0.5 rounded text-[10px] font-medium bg-blue-100 text-blue-700">{licenseTypeLabel[lic.license_type] || lic.license_type}</span>
                    <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${lic.status === "active" ? "bg-green-100 text-green-700" : lic.status === "expired" ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-700"}`}>{lic.status}</span>
                  </div>
                  <span className={`text-xs font-medium ${expired ? "text-red-600" : expiring ? "text-amber-600" : "text-green-600"}`}>
                    {expired ? `Expired ${Math.abs(days)}d ago` : `${days}d remaining`}
                  </span>
                </div>
                <div className="flex gap-4 mt-1 text-xs text-muted-foreground">
                  {lic.issued_by && <span>Issued by: {lic.issued_by}</span>}
                  {lic.issued_date && <span>Issued: {new Date(lic.issued_date).toLocaleDateString()}</span>}
                  <span>Valid upto: {new Date(lic.valid_upto).toLocaleDateString()}</span>
                </div>
              </div>
            );
          })}
          {(licenses || []).length === 0 && <div className="text-center py-8 text-muted-foreground text-sm">No drug licenses registered</div>}
        </div>
      </div>
    );
  }

  if (view === "classifications") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">Schedule Classifications</h2>
        </div>
        <div className="border rounded-lg p-3 bg-gray-50 max-w-lg">
          <h3 className="text-xs font-semibold mb-2">Assign Schedule to Item</h3>
          <div className="flex gap-2 items-end">
            <div className="flex-1">
              <Label className="text-xs">Item</Label>
              <Select value={classForm.itemId} onValueChange={v => setClassForm(f => ({ ...f, itemId: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select item" /></SelectTrigger>
                <SelectContent>
                  {(Array.isArray(items) ? items : (items as any)?.items || []).map((i: any) => (
                    <SelectItem key={i.id} value={String(i.id)}>{i.name} ({i.item_code})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="w-36">
              <Label className="text-xs">Schedule</Label>
              <Select value={classForm.scheduleType} onValueChange={v => setClassForm(f => ({ ...f, scheduleType: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="OTC">OTC</SelectItem>
                  <SelectItem value="G">Schedule G</SelectItem>
                  <SelectItem value="H">Schedule H</SelectItem>
                  <SelectItem value="H1">Schedule H1</SelectItem>
                  <SelectItem value="X">Schedule X</SelectItem>
                  <SelectItem value="narcotic">Narcotic</SelectItem>
                  <SelectItem value="psychotropic">Psychotropic</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <Button size="sm" onClick={addClassification} disabled={!classForm.itemId}><Plus className="h-3.5 w-3.5" /></Button>
          </div>
        </div>
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-gray-50">
              <tr>
                <th className="text-left px-3 py-2 font-medium">Item</th>
                <th className="text-left px-3 py-2 font-medium">Code</th>
                <th className="text-center px-3 py-2 font-medium">Schedule</th>
                <th className="text-center px-3 py-2 font-medium">Rx Required</th>
                <th className="text-center px-3 py-2 font-medium">Register Entry</th>
                <th className="px-3 py-2"></th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {(classifications || []).map((c: any) => (
                <tr key={c.id} className="hover:bg-gray-50">
                  <td className="px-3 py-2">{c.item_name}</td>
                  <td className="px-3 py-2 font-mono">{c.item_code}</td>
                  <td className="px-3 py-2 text-center">
                    <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${scheduleColor[c.schedule_type] || ""}`}>{c.schedule_type}</span>
                  </td>
                  <td className="px-3 py-2 text-center">{c.requires_prescription ? <CheckCircle className="h-3.5 w-3.5 text-green-600 mx-auto" /> : <span className="text-muted-foreground">--</span>}</td>
                  <td className="px-3 py-2 text-center">{c.requires_register_entry ? <CheckCircle className="h-3.5 w-3.5 text-red-600 mx-auto" /> : <span className="text-muted-foreground">--</span>}</td>
                  <td className="px-3 py-2"><Button size="sm" variant="ghost" className="h-6 text-[10px] text-red-600" onClick={() => removeClassification(c.item_id)}><X className="h-3 w-3" /></Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (view === "register") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Button size="sm" variant="ghost" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
            <h2 className="text-lg font-semibold">Narcotic / Controlled Substance Register</h2>
          </div>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={printRegister}><Printer className="h-3.5 w-3.5 mr-1" />Print Register (Form 6)</Button>
            <Button size="sm" onClick={() => setView("addEntry")}><Plus className="h-3.5 w-3.5 mr-1" />New Entry</Button>
          </div>
        </div>
        <div className="flex gap-3 items-end">
          <div className="w-48">
            <Label className="text-xs">Item</Label>
            <Select value={registerItemId} onValueChange={v => { setRegisterItemId(v); }}>
              <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Controlled Items</SelectItem>
                {(registerItems || []).map((i: any) => (
                  <SelectItem key={i.id} value={String(i.id)}>{i.name} ({i.schedule_type})</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div><Label className="text-xs">From</Label><Input type="date" className="h-8 text-xs w-36" value={registerDateFrom} onChange={e => setRegisterDateFrom(e.target.value)} /></div>
          <div><Label className="text-xs">To</Label><Input type="date" className="h-8 text-xs w-36" value={registerDateTo} onChange={e => setRegisterDateTo(e.target.value)} /></div>
        </div>
        <div className="border rounded-lg overflow-hidden">
          <div className="overflow-x-auto max-h-[500px] overflow-y-auto">
            <table className="w-full text-xs">
              <thead className="bg-gray-900 text-white sticky top-0">
                <tr>
                  <th className="text-left px-2 py-2 font-medium">S.No</th>
                  <th className="text-left px-2 py-2 font-medium">Date</th>
                  <th className="text-left px-2 py-2 font-medium">Item</th>
                  <th className="text-left px-2 py-2 font-medium">Batch</th>
                  <th className="text-center px-2 py-2 font-medium">Type</th>
                  <th className="text-right px-2 py-2 font-medium">Received</th>
                  <th className="text-right px-2 py-2 font-medium">Issued</th>
                  <th className="text-right px-2 py-2 font-medium bg-gray-700">Balance</th>
                  <th className="text-left px-2 py-2 font-medium">Rx No.</th>
                  <th className="text-left px-2 py-2 font-medium">Doctor</th>
                  <th className="text-left px-2 py-2 font-medium">Patient</th>
                  <th className="text-left px-2 py-2 font-medium">Witness</th>
                  <th className="text-left px-2 py-2 font-medium">Remarks</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {(register || []).map((r: any) => (
                  <tr key={r.id} className={`hover:bg-gray-50 ${r.is_correction ? "bg-amber-50" : ""} ${parseFloat(r.balance_after) < 0 ? "bg-red-50" : ""}`}>
                    <td className="px-2 py-1.5">{r.id}</td>
                    <td className="px-2 py-1.5 whitespace-nowrap">{new Date(r.transaction_date).toLocaleDateString()}</td>
                    <td className="px-2 py-1.5">{r.item_name}</td>
                    <td className="px-2 py-1.5 font-mono text-[10px]">{r.batch_no || "--"}</td>
                    <td className="px-2 py-1.5 text-center">
                      <span className={`inline-block px-1.5 py-0.5 rounded text-[9px] font-medium ${
                        r.transaction_type === "receipt" ? "bg-green-100 text-green-700" :
                        r.transaction_type === "issue" ? "bg-red-100 text-red-700" :
                        r.transaction_type === "return" ? "bg-blue-100 text-blue-700" :
                        "bg-gray-100 text-gray-700"
                      }`}>{r.transaction_type}</span>
                    </td>
                    <td className="px-2 py-1.5 text-right font-medium text-green-700">
                      {["receipt", "return"].includes(r.transaction_type) ? r.quantity : ""}
                    </td>
                    <td className="px-2 py-1.5 text-right font-medium text-red-700">
                      {["issue", "destruction"].includes(r.transaction_type) ? r.quantity : ""}
                    </td>
                    <td className={`px-2 py-1.5 text-right font-semibold bg-gray-50 ${parseFloat(r.balance_after) < 0 ? "text-red-600" : ""}`}>{r.balance_after}</td>
                    <td className="px-2 py-1.5 font-mono text-[10px]">{r.prescription_number || ""}</td>
                    <td className="px-2 py-1.5">{r.doctor_name || ""}</td>
                    <td className="px-2 py-1.5">{r.patient_name || ""}</td>
                    <td className="px-2 py-1.5">{r.witness_name || ""}</td>
                    <td className="px-2 py-1.5 text-[10px] text-muted-foreground">{r.is_correction ? `CORR #${r.correction_ref_id}` : r.remarks || ""}</td>
                  </tr>
                ))}
                {(register || []).length === 0 && (
                  <tr><td colSpan={13} className="px-3 py-8 text-center text-muted-foreground">No register entries found</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  if (view === "reconciliation") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Button size="sm" variant="ghost" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
            <h2 className="text-lg font-semibold">Monthly Narcotic Reconciliation</h2>
          </div>
        </div>
        <div className="flex gap-3 items-end">
          <div className="w-24">
            <Label className="text-xs">Month</Label>
            <Select value={reconMonth} onValueChange={setReconMonth}>
              <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                {[...Array(12)].map((_, i) => <SelectItem key={i + 1} value={String(i + 1)}>{new Date(2000, i).toLocaleString("default", { month: "short" })}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="w-24">
            <Label className="text-xs">Year</Label>
            <Input type="number" className="h-8 text-xs" value={reconYear} onChange={e => setReconYear(e.target.value)} />
          </div>
        </div>
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-gray-50">
              <tr>
                <th className="text-left px-3 py-2 font-medium">Item</th>
                <th className="text-left px-3 py-2 font-medium">Batch</th>
                <th className="text-center px-3 py-2 font-medium">Schedule</th>
                <th className="text-right px-3 py-2 font-medium">Opening Bal</th>
                <th className="text-right px-3 py-2 font-medium">Received</th>
                <th className="text-right px-3 py-2 font-medium">Issued</th>
                <th className="text-right px-3 py-2 font-medium">Closing Bal</th>
                <th className="text-center px-3 py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {(reconData?.items || []).map((r: any, i: number) => {
                const expected = parseFloat(r.opening_balance || 0) + parseFloat(r.total_received) - parseFloat(r.total_issued);
                const actual = parseFloat(r.closing_balance || 0);
                const match = Math.abs(expected - actual) < 0.01;
                return (
                  <tr key={i} className={`hover:bg-gray-50 ${!match ? "bg-red-50" : ""}`}>
                    <td className="px-3 py-2">{r.item_name}</td>
                    <td className="px-3 py-2 font-mono text-[10px]">{r.batch_no || "--"}</td>
                    <td className="px-3 py-2 text-center">
                      <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${scheduleColor[r.schedule_type] || ""}`}>{r.schedule_type}</span>
                    </td>
                    <td className="px-3 py-2 text-right">{r.opening_balance ?? 0}</td>
                    <td className="px-3 py-2 text-right text-green-700 font-medium">{r.total_received}</td>
                    <td className="px-3 py-2 text-right text-red-700 font-medium">{r.total_issued}</td>
                    <td className="px-3 py-2 text-right font-semibold">{r.closing_balance ?? 0}</td>
                    <td className="px-3 py-2 text-center">
                      {match ? <CheckCircle className="h-3.5 w-3.5 text-green-600 mx-auto" /> : <AlertTriangle className="h-3.5 w-3.5 text-red-600 mx-auto" />}
                    </td>
                  </tr>
                );
              })}
              {(reconData?.items || []).length === 0 && (
                <tr><td colSpan={8} className="px-3 py-8 text-center text-muted-foreground">No transactions found for this period</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (view === "cdsco") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">CDSCO Inspection Report</h2>
        </div>
        <div className="border rounded-lg p-3 bg-gray-50 flex gap-3 items-end">
          <div className="w-48">
            <Label className="text-xs">Controlled Item *</Label>
            <Select value={cdscoItemId} onValueChange={setCdscoItemId}>
              <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select item" /></SelectTrigger>
              <SelectContent>
                {(registerItems || []).map((i: any) => (
                  <SelectItem key={i.id} value={String(i.id)}>{i.name} ({i.schedule_type})</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div><Label className="text-xs">From</Label><Input type="date" className="h-8 text-xs w-36" value={cdscoFrom} onChange={e => setCdscoFrom(e.target.value)} /></div>
          <div><Label className="text-xs">To</Label><Input type="date" className="h-8 text-xs w-36" value={cdscoTo} onChange={e => setCdscoTo(e.target.value)} /></div>
          <Button size="sm" onClick={fetchCdsco}>Generate Report</Button>
          {cdscoData && <Button size="sm" variant="outline" onClick={printCdsco}><Printer className="h-3.5 w-3.5 mr-1" />Print PDF</Button>}
        </div>
        {cdscoData && (
          <div className="space-y-2">
            <div className="flex items-center gap-3">
              <span className="text-sm font-semibold">{cdscoData.item.name}</span>
              <span className="text-xs text-muted-foreground">{cdscoData.item.item_code}</span>
              {cdscoData.item.schedule_type && (
                <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${scheduleColor[cdscoData.item.schedule_type] || ""}`}>{cdscoData.item.schedule_type}</span>
              )}
              <span className="text-xs text-muted-foreground">{cdscoData.transactions.length} transactions</span>
            </div>
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-xs">
                <thead className="bg-gray-900 text-white">
                  <tr>
                    <th className="text-left px-2 py-2 font-medium">#</th>
                    <th className="text-left px-2 py-2 font-medium">Date</th>
                    <th className="text-left px-2 py-2 font-medium">Batch</th>
                    <th className="text-center px-2 py-2 font-medium">Type</th>
                    <th className="text-right px-2 py-2 font-medium">Recd</th>
                    <th className="text-right px-2 py-2 font-medium">Issued</th>
                    <th className="text-right px-2 py-2 font-medium bg-gray-700">Balance</th>
                    <th className="text-left px-2 py-2 font-medium">Rx No</th>
                    <th className="text-left px-2 py-2 font-medium">Doctor (Reg#)</th>
                    <th className="text-left px-2 py-2 font-medium">Patient</th>
                    <th className="text-left px-2 py-2 font-medium">Witness</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {(cdscoData.transactions || []).map((t: any) => (
                    <tr key={t.id} className={`hover:bg-gray-50 ${t.is_correction ? "bg-amber-50" : ""}`}>
                      <td className="px-2 py-1.5">{t.id}</td>
                      <td className="px-2 py-1.5 whitespace-nowrap">{new Date(t.transaction_date).toLocaleDateString()}</td>
                      <td className="px-2 py-1.5 font-mono text-[10px]">{t.batch_no || "--"}</td>
                      <td className="px-2 py-1.5 text-center">
                        <span className={`inline-block px-1.5 py-0.5 rounded text-[9px] font-medium ${
                          t.transaction_type === "receipt" ? "bg-green-100 text-green-700" : "bg-red-100 text-red-700"
                        }`}>{t.transaction_type}</span>
                      </td>
                      <td className="px-2 py-1.5 text-right text-green-700">{["receipt", "return"].includes(t.transaction_type) ? t.quantity : ""}</td>
                      <td className="px-2 py-1.5 text-right text-red-700">{["issue", "destruction"].includes(t.transaction_type) ? t.quantity : ""}</td>
                      <td className="px-2 py-1.5 text-right font-semibold bg-gray-50">{t.balance_after}</td>
                      <td className="px-2 py-1.5 font-mono text-[10px]">{t.prescription_number || ""}</td>
                      <td className="px-2 py-1.5">{t.doctor_name}{t.doctor_reg_number ? ` (${t.doctor_reg_number})` : ""}</td>
                      <td className="px-2 py-1.5">{t.patient_name || ""}</td>
                      <td className="px-2 py-1.5">{t.witness_name || ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (view === "narcoticRegister") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Button size="sm" variant="ghost" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
            <h2 className="text-lg font-semibold">NDPS Narcotic Register</h2>
            <span className="text-[10px] bg-red-100 text-red-700 px-2 py-0.5 rounded font-medium">Write-Once Ledger</span>
          </div>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => setView("narcoticCorrection")}><RotateCcw className="h-3.5 w-3.5 mr-1" />Correction</Button>
            <Button size="sm" variant="outline" className="text-red-600 border-red-200" onClick={() => setView("narcoticDestruction")}><Trash2 className="h-3.5 w-3.5 mr-1" />Destruction</Button>
            <Button size="sm" onClick={() => setView("narcoticEntry")}><Plus className="h-3.5 w-3.5 mr-1" />New Entry</Button>
          </div>
        </div>
        <div className="flex gap-3 items-end">
          <div className="w-48">
            <Label className="text-xs">Drug</Label>
            <Select value={narcItemId} onValueChange={setNarcItemId}>
              <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Narcotic Items</SelectItem>
                {(narcItems || []).map((i: any) => (
                  <SelectItem key={i.id} value={String(i.id)}>{i.name} ({i.schedule_type})</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div><Label className="text-xs">From</Label><Input type="date" className="h-8 text-xs w-36" value={narcDateFrom} onChange={e => setNarcDateFrom(e.target.value)} /></div>
          <div><Label className="text-xs">To</Label><Input type="date" className="h-8 text-xs w-36" value={narcDateTo} onChange={e => setNarcDateTo(e.target.value)} /></div>
          <div><Label className="text-xs">Batch No</Label><Input placeholder="Filter by batch" className="h-8 text-xs w-32" value={narcBatchFilter} onChange={e => setNarcBatchFilter(e.target.value)} /></div>
        </div>
        <div className="border rounded-lg overflow-hidden">
          <div className="overflow-x-auto max-h-[500px] overflow-y-auto">
            <table className="w-full text-xs">
              <thead className="bg-gray-900 text-white sticky top-0">
                <tr>
                  <th className="text-left px-2 py-2 font-medium">S.No</th>
                  <th className="text-left px-2 py-2 font-medium">Date</th>
                  <th className="text-left px-2 py-2 font-medium">Item</th>
                  <th className="text-left px-2 py-2 font-medium">Batch</th>
                  <th className="text-center px-2 py-2 font-medium">Type</th>
                  <th className="text-right px-2 py-2 font-medium">Received</th>
                  <th className="text-right px-2 py-2 font-medium">Issued</th>
                  <th className="text-right px-2 py-2 font-medium bg-gray-700">Balance</th>
                  <th className="text-left px-2 py-2 font-medium">Rx No.</th>
                  <th className="text-left px-2 py-2 font-medium">Doctor (Reg#)</th>
                  <th className="text-left px-2 py-2 font-medium">Patient</th>
                  <th className="text-left px-2 py-2 font-medium">Witness</th>
                  <th className="text-left px-2 py-2 font-medium">Remarks</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {(narcRegister || []).map((r: any) => (
                  <tr key={r.id} className={`${r.is_correction ? "bg-amber-50" : ""} ${r.transaction_type === "destruction" ? "bg-red-50" : ""}`}>
                    <td className="px-2 py-1.5">{r.id}</td>
                    <td className="px-2 py-1.5 whitespace-nowrap">{new Date(r.transaction_date).toLocaleDateString()}</td>
                    <td className="px-2 py-1.5">{r.item_name}</td>
                    <td className="px-2 py-1.5 font-mono text-[10px]">{r.batch_no || "--"}</td>
                    <td className="px-2 py-1.5 text-center">
                      <span className={`inline-block px-1.5 py-0.5 rounded text-[9px] font-medium ${
                        r.transaction_type === "receipt" ? "bg-green-100 text-green-700" :
                        r.transaction_type === "issue" ? "bg-red-100 text-red-700" :
                        r.transaction_type === "return" ? "bg-blue-100 text-blue-700" :
                        r.transaction_type === "destruction" ? "bg-gray-800 text-white" :
                        "bg-gray-100 text-gray-700"
                      }`}>{r.transaction_type}</span>
                    </td>
                    <td className="px-2 py-1.5 text-right font-medium text-green-700">
                      {["receipt", "return"].includes(r.transaction_type) ? r.quantity : ""}
                    </td>
                    <td className="px-2 py-1.5 text-right font-medium text-red-700">
                      {["issue", "destruction", "transfer"].includes(r.transaction_type) ? r.quantity : ""}
                    </td>
                    <td className="px-2 py-1.5 text-right font-semibold bg-gray-50">{r.balance_after}</td>
                    <td className="px-2 py-1.5 font-mono text-[10px]">{r.prescription_number || ""}</td>
                    <td className="px-2 py-1.5">{r.doctor_name}{r.doctor_reg_number ? ` (${r.doctor_reg_number})` : ""}</td>
                    <td className="px-2 py-1.5">{r.patient_name || ""}{r.patient_age ? ` (${r.patient_age}y)` : ""}</td>
                    <td className="px-2 py-1.5">{r.witness_name || ""}</td>
                    <td className="px-2 py-1.5 text-[10px] text-muted-foreground">
                      {r.is_correction ? <span className="text-amber-700 font-medium">CORR #{r.correction_ref_id}</span> : ""}
                      {r.transaction_type === "destruction" ? <span className="text-red-700 font-medium">DESTROYED</span> : ""}
                      {!r.is_correction && r.transaction_type !== "destruction" ? (r.remarks || "") : ""}
                    </td>
                  </tr>
                ))}
                {(narcRegister || []).length === 0 && (
                  <tr><td colSpan={13} className="px-3 py-8 text-center text-muted-foreground">No narcotic register entries found</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  if (view === "narcoticEntry") {
    const narcIsIssue = narcEntryForm.transactionType === "issue";
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("narcoticRegister")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">New Narcotic Register Entry</h2>
        </div>
        <div className="border rounded-lg p-4 space-y-4 max-w-3xl">
          <div className="grid grid-cols-3 gap-3">
            <div>
              <Label className="text-xs">Drug *</Label>
              <Select value={narcEntryForm.itemId} onValueChange={v => setNarcEntryForm(f => ({ ...f, itemId: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select narcotic drug" /></SelectTrigger>
                <SelectContent>
                  {(narcItems || []).map((i: any) => (
                    <SelectItem key={i.id} value={String(i.id)}>{i.name} ({i.schedule_type})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Transaction Type *</Label>
              <Select value={narcEntryForm.transactionType} onValueChange={v => setNarcEntryForm(f => ({ ...f, transactionType: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="receipt">Receipt</SelectItem>
                  <SelectItem value="issue">Issue</SelectItem>
                  <SelectItem value="return">Return</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div><Label className="text-xs">Date *</Label><Input type="date" className="h-8 text-xs" value={narcEntryForm.transactionDate} onChange={e => setNarcEntryForm(f => ({ ...f, transactionDate: e.target.value }))} /></div>
            <div><Label className="text-xs">Batch No</Label><Input className="h-8 text-xs" value={narcEntryForm.batchNo} onChange={e => setNarcEntryForm(f => ({ ...f, batchNo: e.target.value }))} /></div>
            <div><Label className="text-xs">Quantity *</Label><Input type="number" className="h-8 text-xs" value={narcEntryForm.quantity} onChange={e => setNarcEntryForm(f => ({ ...f, quantity: e.target.value }))} /></div>
            <div><Label className="text-xs">Witness Name {narcIsIssue ? "*" : ""}</Label><Input className="h-8 text-xs" value={narcEntryForm.witnessName} onChange={e => setNarcEntryForm(f => ({ ...f, witnessName: e.target.value }))} /></div>
          </div>
          <div><Label className="text-xs">Witness Designation</Label><Input className="h-8 text-xs max-w-xs" value={narcEntryForm.witnessDesignation} onChange={e => setNarcEntryForm(f => ({ ...f, witnessDesignation: e.target.value }))} /></div>
          {narcIsIssue && (
            <div className="border-t pt-3">
              <h3 className="text-xs font-semibold mb-2 text-red-700">Prescription Details (mandatory for narcotic issue)</h3>
              <div className="grid grid-cols-3 gap-3">
                <div><Label className="text-xs">Prescription No *</Label><Input className="h-8 text-xs" value={narcEntryForm.prescriptionNumber} onChange={e => setNarcEntryForm(f => ({ ...f, prescriptionNumber: e.target.value }))} /></div>
                <div><Label className="text-xs">Doctor Name *</Label><Input className="h-8 text-xs" value={narcEntryForm.doctorName} onChange={e => setNarcEntryForm(f => ({ ...f, doctorName: e.target.value }))} /></div>
                <div><Label className="text-xs">Doctor Reg. No *</Label><Input className="h-8 text-xs" value={narcEntryForm.doctorRegNumber} onChange={e => setNarcEntryForm(f => ({ ...f, doctorRegNumber: e.target.value }))} /></div>
                <div><Label className="text-xs">Patient Name *</Label><Input className="h-8 text-xs" value={narcEntryForm.patientName} onChange={e => setNarcEntryForm(f => ({ ...f, patientName: e.target.value }))} /></div>
                <div><Label className="text-xs">Patient Age *</Label><Input type="number" className="h-8 text-xs" value={narcEntryForm.patientAge} onChange={e => setNarcEntryForm(f => ({ ...f, patientAge: e.target.value }))} /></div>
                <div><Label className="text-xs">Patient ID *</Label><Input className="h-8 text-xs" value={narcEntryForm.patientId} onChange={e => setNarcEntryForm(f => ({ ...f, patientId: e.target.value }))} /></div>
              </div>
            </div>
          )}
          <div><Label className="text-xs">Remarks</Label><Input className="h-8 text-xs" value={narcEntryForm.remarks} onChange={e => setNarcEntryForm(f => ({ ...f, remarks: e.target.value }))} /></div>
          {narcIsIssue && (!narcEntryForm.prescriptionNumber || !narcEntryForm.doctorName || !narcEntryForm.doctorRegNumber || !narcEntryForm.patientName || !narcEntryForm.patientAge || !narcEntryForm.patientId || !narcEntryForm.witnessName) && (
            <p className="text-xs text-red-600">All prescription, doctor, patient, and witness fields are mandatory for narcotic issue transactions.</p>
          )}
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={() => setView("narcoticRegister")}>Cancel</Button>
            <Button size="sm" onClick={createNarcEntry} disabled={!narcEntryForm.itemId || !narcEntryForm.quantity || (narcEntryForm.transactionType === "issue" && (!narcEntryForm.prescriptionNumber || !narcEntryForm.doctorName || !narcEntryForm.doctorRegNumber || !narcEntryForm.patientName || !narcEntryForm.patientAge || !narcEntryForm.patientId || !narcEntryForm.witnessName))}>Record Entry</Button>
          </div>
        </div>
      </div>
    );
  }

  if (view === "narcoticDestruction") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("narcoticRegister")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">Record Narcotic Destruction</h2>
        </div>
        <div className="border border-red-200 rounded-lg p-4 space-y-4 max-w-3xl bg-red-50/30">
          <div className="bg-red-100 text-red-800 text-xs p-2 rounded">This records the destruction of expired/damaged narcotic substances. Two witnesses and destruction method are mandatory for regulatory compliance.</div>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <Label className="text-xs">Drug *</Label>
              <Select value={narcDestructionForm.itemId} onValueChange={v => setNarcDestructionForm(f => ({ ...f, itemId: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select drug" /></SelectTrigger>
                <SelectContent>
                  {(narcItems || []).map((i: any) => (
                    <SelectItem key={i.id} value={String(i.id)}>{i.name} ({i.schedule_type})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div><Label className="text-xs">Batch No</Label><Input className="h-8 text-xs" value={narcDestructionForm.batchNo} onChange={e => setNarcDestructionForm(f => ({ ...f, batchNo: e.target.value }))} /></div>
            <div><Label className="text-xs">Date *</Label><Input type="date" className="h-8 text-xs" value={narcDestructionForm.transactionDate} onChange={e => setNarcDestructionForm(f => ({ ...f, transactionDate: e.target.value }))} /></div>
            <div><Label className="text-xs">Quantity Destroyed *</Label><Input type="number" className="h-8 text-xs" value={narcDestructionForm.quantity} onChange={e => setNarcDestructionForm(f => ({ ...f, quantity: e.target.value }))} /></div>
            <div>
              <Label className="text-xs">Destruction Method *</Label>
              <Select value={narcDestructionForm.destructionMethod} onValueChange={v => setNarcDestructionForm(f => ({ ...f, destructionMethod: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select method" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="incineration">Incineration</SelectItem>
                  <SelectItem value="chemical_decomposition">Chemical Decomposition</SelectItem>
                  <SelectItem value="flushing">Flushing (as per guidelines)</SelectItem>
                  <SelectItem value="encapsulation">Encapsulation & Landfill</SelectItem>
                  <SelectItem value="other">Other</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div><Label className="text-xs">Witness (Primary) *</Label><Input className="h-8 text-xs" value={narcDestructionForm.witnessName} onChange={e => setNarcDestructionForm(f => ({ ...f, witnessName: e.target.value }))} /></div>
          </div>
          <div className="border-t pt-3">
            <h3 className="text-xs font-semibold mb-2">Destruction Witnesses (Two Required)</h3>
            <div className="grid grid-cols-2 gap-3">
              <div><Label className="text-xs">Witness 1 Name *</Label><Input className="h-8 text-xs" value={narcDestructionForm.destructionWitness1} onChange={e => setNarcDestructionForm(f => ({ ...f, destructionWitness1: e.target.value }))} /></div>
              <div><Label className="text-xs">Witness 2 Name *</Label><Input className="h-8 text-xs" value={narcDestructionForm.destructionWitness2} onChange={e => setNarcDestructionForm(f => ({ ...f, destructionWitness2: e.target.value }))} /></div>
            </div>
          </div>
          <div><Label className="text-xs">Remarks *</Label><Input className="h-8 text-xs" value={narcDestructionForm.remarks} onChange={e => setNarcDestructionForm(f => ({ ...f, remarks: e.target.value }))} /></div>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={() => setView("narcoticRegister")}>Cancel</Button>
            <Button size="sm" variant="destructive" onClick={createDestructionEntry}
              disabled={!narcDestructionForm.itemId || !narcDestructionForm.quantity || !narcDestructionForm.destructionWitness1 || !narcDestructionForm.destructionWitness2 || !narcDestructionForm.destructionMethod || !narcDestructionForm.witnessName || !narcDestructionForm.remarks}>
              Record Destruction
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (view === "narcoticCorrection") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("narcoticRegister")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">Correction Entry</h2>
        </div>
        <div className="border border-amber-200 rounded-lg p-4 space-y-4 max-w-3xl bg-amber-50/30">
          <div className="bg-amber-100 text-amber-800 text-xs p-2 rounded">Original entries remain immutable. A new correction entry will be created with a cross-reference. Dual signature (countersigning) is required.</div>
          <div className="grid grid-cols-3 gap-3">
            <div><Label className="text-xs">Original Entry # *</Label><Input type="number" className="h-8 text-xs" placeholder="Entry ID to correct" value={correctionForm.refId} onChange={e => setCorrectionForm(f => ({ ...f, refId: e.target.value }))} /></div>
            <div>
              <Label className="text-xs">Correction Type *</Label>
              <Select value={correctionForm.transactionType} onValueChange={v => setCorrectionForm(f => ({ ...f, transactionType: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="receipt">Receipt (Add)</SelectItem>
                  <SelectItem value="issue">Issue (Subtract)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div><Label className="text-xs">Corrected Quantity *</Label><Input type="number" className="h-8 text-xs" value={correctionForm.correctedQuantity} onChange={e => setCorrectionForm(f => ({ ...f, correctedQuantity: e.target.value }))} /></div>
          </div>
          <div><Label className="text-xs">Reason for Correction *</Label><Input className="h-8 text-xs" value={correctionForm.correctionReason} onChange={e => setCorrectionForm(f => ({ ...f, correctionReason: e.target.value }))} /></div>
          <div className="grid grid-cols-2 gap-3">
            <div><Label className="text-xs">Countersigned By (Dual Signature) *</Label><Input className="h-8 text-xs" value={correctionForm.countersignedBy} onChange={e => setCorrectionForm(f => ({ ...f, countersignedBy: e.target.value }))} /></div>
            <div><Label className="text-xs">Witness Name *</Label><Input className="h-8 text-xs" value={correctionForm.witnessName} onChange={e => setCorrectionForm(f => ({ ...f, witnessName: e.target.value }))} /></div>
          </div>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={() => setView("narcoticRegister")}>Cancel</Button>
            <Button size="sm" onClick={submitCorrection}
              disabled={!correctionForm.refId || !correctionForm.correctionReason || !correctionForm.countersignedBy || !correctionForm.correctedQuantity || !correctionForm.witnessName}>
              Submit Correction
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (view === "narcoticRecon") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Button size="sm" variant="ghost" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
            <h2 className="text-lg font-semibold">Narcotic Stock Reconciliation</h2>
          </div>
          <Button size="sm" onClick={() => setView("narcoticReconForm")}><Plus className="h-3.5 w-3.5 mr-1" />New Reconciliation</Button>
        </div>
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-gray-50">
              <tr>
                <th className="text-left px-3 py-2 font-medium">Date</th>
                <th className="text-left px-3 py-2 font-medium">Item</th>
                <th className="text-left px-3 py-2 font-medium">Batch</th>
                <th className="text-center px-3 py-2 font-medium">Type</th>
                <th className="text-right px-3 py-2 font-medium">System Bal</th>
                <th className="text-right px-3 py-2 font-medium">Physical Count</th>
                <th className="text-right px-3 py-2 font-medium">Variance</th>
                <th className="text-left px-3 py-2 font-medium">Witness</th>
                <th className="text-left px-3 py-2 font-medium">Performed By</th>
                <th className="text-center px-3 py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {(narcReconHistory || []).map((r: any) => {
                const v = parseFloat(r.variance);
                const hasVar = Math.abs(v) > 0.001;
                return (
                  <tr key={r.id} className={hasVar ? "bg-red-50" : ""}>
                    <td className="px-3 py-2 whitespace-nowrap">{new Date(r.reconciliation_date).toLocaleDateString()}</td>
                    <td className="px-3 py-2">{r.item_name}</td>
                    <td className="px-3 py-2 font-mono text-[10px]">{r.batch_no || "--"}</td>
                    <td className="px-3 py-2 text-center"><span className="inline-block px-1.5 py-0.5 rounded text-[9px] font-medium bg-blue-100 text-blue-700">{r.reconciliation_type}</span></td>
                    <td className="px-3 py-2 text-right">{r.system_balance}</td>
                    <td className="px-3 py-2 text-right font-medium">{r.physical_count}</td>
                    <td className={`px-3 py-2 text-right font-semibold ${hasVar ? "text-red-600" : "text-green-600"}`}>{v > 0 ? "+" : ""}{r.variance}</td>
                    <td className="px-3 py-2">{r.witness_name}</td>
                    <td className="px-3 py-2">{r.performed_by}</td>
                    <td className="px-3 py-2 text-center">
                      {hasVar ? <AlertTriangle className="h-3.5 w-3.5 text-red-600 mx-auto" /> : <CheckCircle className="h-3.5 w-3.5 text-green-600 mx-auto" />}
                    </td>
                  </tr>
                );
              })}
              {(narcReconHistory || []).length === 0 && (
                <tr><td colSpan={10} className="px-3 py-8 text-center text-muted-foreground">No reconciliation records found</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (view === "narcoticReconForm") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("narcoticRecon")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">Submit Reconciliation</h2>
        </div>
        <div className="border rounded-lg p-4 space-y-4 max-w-3xl">
          <div className="bg-blue-50 text-blue-800 text-xs p-2 rounded">Enter the physical count for a narcotic drug. The system will automatically compare it against the running balance and generate a variance alert if discrepancies are found.</div>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <Label className="text-xs">Drug *</Label>
              <Select value={reconForm.itemId} onValueChange={v => setReconForm(f => ({ ...f, itemId: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select drug" /></SelectTrigger>
                <SelectContent>
                  {(narcItems || []).map((i: any) => (
                    <SelectItem key={i.id} value={String(i.id)}>{i.name} ({i.schedule_type})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Type</Label>
              <Select value={reconForm.reconciliationType} onValueChange={v => setReconForm(f => ({ ...f, reconciliationType: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="daily">Daily</SelectItem>
                  <SelectItem value="monthly">Monthly</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div><Label className="text-xs">Date *</Label><Input type="date" className="h-8 text-xs" value={reconForm.reconciliationDate} onChange={e => setReconForm(f => ({ ...f, reconciliationDate: e.target.value }))} /></div>
            <div><Label className="text-xs">Batch No</Label><Input className="h-8 text-xs" value={reconForm.batchNo} onChange={e => setReconForm(f => ({ ...f, batchNo: e.target.value }))} /></div>
            <div><Label className="text-xs">Physical Count *</Label><Input type="number" className="h-8 text-xs" value={reconForm.physicalCount} onChange={e => setReconForm(f => ({ ...f, physicalCount: e.target.value }))} /></div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div><Label className="text-xs">Witness Name *</Label><Input className="h-8 text-xs" value={reconForm.witnessName} onChange={e => setReconForm(f => ({ ...f, witnessName: e.target.value }))} /></div>
            <div><Label className="text-xs">Witness Designation</Label><Input className="h-8 text-xs" value={reconForm.witnessDesignation} onChange={e => setReconForm(f => ({ ...f, witnessDesignation: e.target.value }))} /></div>
          </div>
          <div><Label className="text-xs">Remarks</Label><Input className="h-8 text-xs" value={reconForm.remarks} onChange={e => setReconForm(f => ({ ...f, remarks: e.target.value }))} /></div>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={() => setView("narcoticRecon")}>Cancel</Button>
            <Button size="sm" onClick={submitReconciliation}
              disabled={!reconForm.itemId || !reconForm.physicalCount || !reconForm.witnessName}>
              Submit Reconciliation
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (view === "varianceAlerts") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">Narcotic Variance Alerts</h2>
          {(varianceAlerts || []).length > 0 && <span className="text-[10px] bg-red-100 text-red-700 px-2 py-0.5 rounded font-medium">{varianceAlerts!.length} Open</span>}
        </div>
        <div className="space-y-2">
          {(varianceAlerts || []).map((a: any) => (
            <div key={a.id} className={`border rounded-lg p-4 ${a.severity === "critical" ? "border-red-400 bg-red-50" : "border-amber-300 bg-amber-50"}`}>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <AlertTriangle className={`h-5 w-5 ${a.severity === "critical" ? "text-red-600" : "text-amber-600"}`} />
                  <div>
                    <span className="text-sm font-semibold">{a.item_name}</span>
                    <span className="text-xs text-muted-foreground ml-2">{a.item_code}</span>
                    {a.schedule_type && <span className={`ml-2 inline-block px-1.5 py-0.5 rounded text-[9px] font-medium ${scheduleColor[a.schedule_type] || ""}`}>{a.schedule_type}</span>}
                  </div>
                </div>
                <Button size="sm" variant="outline" onClick={() => acknowledgeAlert(a.id)}>Acknowledge</Button>
              </div>
              <div className="grid grid-cols-4 gap-4 mt-3 text-xs">
                <div><span className="text-muted-foreground">System Balance:</span> <span className="font-semibold">{a.system_balance}</span></div>
                <div><span className="text-muted-foreground">Physical Count:</span> <span className="font-semibold">{a.physical_count}</span></div>
                <div><span className="text-muted-foreground">Variance:</span> <span className={`font-semibold ${parseFloat(a.variance) !== 0 ? "text-red-600" : ""}`}>{a.variance}</span></div>
                <div><span className="text-muted-foreground">Severity:</span> <span className={`font-semibold ${a.severity === "critical" ? "text-red-600" : "text-amber-600"}`}>{a.severity.toUpperCase()}</span></div>
              </div>
              <div className="flex gap-4 mt-2 text-xs text-muted-foreground">
                <span>Date: {new Date(a.reconciliation_date).toLocaleDateString()}</span>
                <span>Performed by: {a.performed_by}</span>
                <span>Witness: {a.recon_witness}</span>
              </div>
            </div>
          ))}
          {(varianceAlerts || []).length === 0 && (
            <div className="text-center py-12 text-muted-foreground">
              <CheckCircle className="h-8 w-8 mx-auto mb-2 text-green-500" />
              <p className="text-sm">No open variance alerts</p>
              <p className="text-xs mt-1">All narcotic stock reconciliations are within acceptable limits</p>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (view === "form6") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">NDPS Form 6 — Register of Narcotic Drugs</h2>
        </div>
        <div className="border rounded-lg p-3 bg-gray-50 flex gap-3 items-end flex-wrap">
          <div className="w-48">
            <Label className="text-xs">Drug *</Label>
            <Select value={form6ItemId} onValueChange={setForm6ItemId}>
              <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select drug" /></SelectTrigger>
              <SelectContent>
                {(narcItems || []).map((i: any) => (
                  <SelectItem key={i.id} value={String(i.id)}>{i.name} ({i.schedule_type})</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div><Label className="text-xs">From</Label><Input type="date" className="h-8 text-xs w-36" value={form6From} onChange={e => setForm6From(e.target.value)} /></div>
          <div><Label className="text-xs">To</Label><Input type="date" className="h-8 text-xs w-36" value={form6To} onChange={e => setForm6To(e.target.value)} /></div>
          <Button size="sm" onClick={printForm6} disabled={!form6ItemId}><Download className="h-3.5 w-3.5 mr-1" />Generate Form 6 PDF</Button>
        </div>
        <div className="bg-blue-50 text-blue-800 text-xs p-3 rounded border border-blue-200">
          <strong>NDPS Rules Form 6</strong> — Register maintained under Rule 53(2) of the Narcotic Drugs and Psychotropic Substances Rules, 1985.
          Select a drug and date range, then click Generate to download the government-prescribed format PDF with numbered pages.
        </div>
      </div>
    );
  }

  if (view === "form1") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">NDPS Form 1 — Annual Return</h2>
        </div>
        <div className="border rounded-lg p-3 bg-gray-50 flex gap-3 items-end">
          <div className="w-32">
            <Label className="text-xs">Financial Year Starting</Label>
            <Input type="number" className="h-8 text-xs" value={form1Year} onChange={e => setForm1Year(e.target.value)} />
          </div>
          <Button size="sm" onClick={printForm1}><Download className="h-3.5 w-3.5 mr-1" />Generate Form 1 PDF</Button>
        </div>
        <div className="bg-blue-50 text-blue-800 text-xs p-3 rounded border border-blue-200">
          <strong>NDPS Act Form 1</strong> — Annual Return under Section 9(1)(b) of the Narcotic Drugs and Psychotropic Substances Act, 1985.
          This report summarizes all narcotic drug consumption for the financial year (April to March). Select the starting year and click Generate.
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">Drug License & Narcotic Register</h2>
          <p className="text-xs text-muted-foreground">Drug license management, schedule classifications, and controlled substance tracking</p>
        </div>
      </div>

      {stats && (
        <div className="grid grid-cols-3 gap-3">
          <StatCard label="Active Licenses" value={stats.active_licenses} icon={<FileCheck className="h-4 w-4 text-green-600" />} />
          <StatCard label="Expiring Soon (90d)" value={stats.expiring_soon} icon={<Bell className="h-4 w-4 text-amber-500" />} variant={parseInt(stats.expiring_soon) > 0 ? "warning" : ""} />
          <StatCard label="Negative Balance Alerts" value={stats.negative_balance_alerts} icon={<AlertTriangle className="h-4 w-4 text-red-500" />} variant={parseInt(stats.negative_balance_alerts) > 0 ? "danger" : ""} />
        </div>
      )}

      {(varianceAlerts || []).length > 0 && (
        <div className="border border-red-400 rounded-lg p-3 bg-red-50">
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-red-600" />
              <span className="text-xs font-semibold text-red-800">Narcotic Variance Alerts</span>
              <span className="text-[10px] bg-red-200 text-red-800 px-1.5 py-0.5 rounded">{varianceAlerts!.length} Open</span>
            </div>
            <Button size="sm" variant="ghost" className="text-xs text-red-700 h-6" onClick={() => setView("varianceAlerts")}>View All</Button>
          </div>
          <div className="space-y-1">
            {varianceAlerts!.slice(0, 3).map((a: any) => (
              <div key={a.id} className="flex items-center justify-between text-xs bg-white rounded px-2 py-1 border border-red-200">
                <span className="font-medium">{a.item_name}</span>
                <span className="text-red-600 font-medium">Variance: {a.variance}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {licenses && licenses.some((l: any) => parseInt(l.days_until_expiry) <= 90 && parseInt(l.days_until_expiry) > 0) && (
        <div className="border border-amber-300 rounded-lg p-3 bg-amber-50">
          <div className="flex items-center gap-2 mb-2">
            <Bell className="h-4 w-4 text-amber-600" />
            <span className="text-xs font-semibold text-amber-800">License Expiry Alerts</span>
          </div>
          <div className="space-y-1">
            {licenses.filter((l: any) => parseInt(l.days_until_expiry) <= 90 && parseInt(l.days_until_expiry) > 0).map((l: any) => (
              <div key={l.id} className="flex items-center justify-between text-xs bg-white rounded px-2 py-1">
                <span>{licenseTypeLabel[l.license_type]} - {l.license_number}</span>
                <span className="text-amber-600 font-medium">{l.days_until_expiry}d remaining</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
        <button onClick={() => setView("narcoticRegister")} className="border border-red-200 rounded-lg p-4 text-left hover:bg-red-50/50 transition-colors">
          <div className="flex items-center gap-2 mb-2">
            <BookOpen className="h-5 w-5 text-red-600" />
            <span className="text-sm font-semibold">NDPS Narcotic Register</span>
          </div>
          <p className="text-xs text-muted-foreground">Write-once ledger for all narcotic and Schedule X transactions (NDPS Act compliant)</p>
          <div className="flex gap-2 mt-2">
            <span className="text-[10px] bg-red-100 text-red-700 px-1.5 py-0.5 rounded">{narcStats?.recent_entries || 0} entries (30d)</span>
            {parseInt(narcStats?.open_alerts || "0") > 0 && <span className="text-[10px] bg-red-200 text-red-800 px-1.5 py-0.5 rounded">{narcStats?.open_alerts} alerts</span>}
          </div>
        </button>

        <button onClick={() => setView("narcoticRecon")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition-colors">
          <div className="flex items-center gap-2 mb-2">
            <ClipboardCheck className="h-5 w-5 text-green-600" />
            <span className="text-sm font-semibold">Stock Reconciliation</span>
          </div>
          <p className="text-xs text-muted-foreground">Daily/monthly physical count with witness sign-off and variance alerts</p>
          <div className="mt-2">
            <span className="text-[10px] bg-green-100 text-green-700 px-1.5 py-0.5 rounded">{narcStats?.recent_reconciliations || 0} this week</span>
          </div>
        </button>

        <button onClick={() => setView("varianceAlerts")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition-colors">
          <div className="flex items-center gap-2 mb-2">
            <AlertTriangle className="h-5 w-5 text-red-500" />
            <span className="text-sm font-semibold">Variance Alerts</span>
          </div>
          <p className="text-xs text-muted-foreground">View open narcotic variance alerts requiring investigation</p>
          <div className="mt-2">
            <span className={`text-[10px] px-1.5 py-0.5 rounded ${parseInt(narcStats?.open_alerts || "0") > 0 ? "bg-red-100 text-red-700" : "bg-green-100 text-green-700"}`}>
              {narcStats?.open_alerts || 0} open alerts
            </span>
          </div>
        </button>

        <button onClick={() => setView("form6")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition-colors">
          <div className="flex items-center gap-2 mb-2">
            <FileSpreadsheet className="h-5 w-5 text-blue-600" />
            <span className="text-sm font-semibold">Form 6 (NDPS)</span>
          </div>
          <p className="text-xs text-muted-foreground">Generate narcotic register in NDPS Rules Form 6 prescribed format (PDF)</p>
        </button>

        <button onClick={() => setView("form1")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition-colors">
          <div className="flex items-center gap-2 mb-2">
            <FileText className="h-5 w-5 text-indigo-600" />
            <span className="text-sm font-semibold">Form 1 (Annual Return)</span>
          </div>
          <p className="text-xs text-muted-foreground">Annual narcotic consumption report under NDPS Act Section 9(1)(b)</p>
        </button>

        <button onClick={() => setView("licenses")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition-colors">
          <div className="flex items-center gap-2 mb-2">
            <FileCheck className="h-5 w-5 text-blue-500" />
            <span className="text-sm font-semibold">Drug Licenses</span>
          </div>
          <p className="text-xs text-muted-foreground">View and manage all drug licenses with expiry tracking</p>
          <div className="flex gap-2 mt-2">
            <span className="text-[10px] bg-green-100 text-green-700 px-1.5 py-0.5 rounded">{stats?.active_licenses || 0} Active</span>
            <span className="text-[10px] bg-red-100 text-red-700 px-1.5 py-0.5 rounded">{stats?.expired_licenses || 0} Expired</span>
          </div>
        </button>

        <button onClick={() => setView("classifications")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition-colors">
          <div className="flex items-center gap-2 mb-2">
            <ShieldAlert className="h-5 w-5 text-violet-500" />
            <span className="text-sm font-semibold">Schedule Classifications</span>
          </div>
          <p className="text-xs text-muted-foreground">Assign drug schedules (H, H1, X, Narcotic, Psychotropic, OTC) to items</p>
          <div className="mt-2">
            <span className="text-[10px] bg-red-100 text-red-700 px-1.5 py-0.5 rounded">{stats?.controlled_items || 0} Controlled Items</span>
          </div>
        </button>

        <button onClick={() => setView("register")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition-colors">
          <div className="flex items-center gap-2 mb-2">
            <BookOpen className="h-5 w-5 text-gray-500" />
            <span className="text-sm font-semibold">Legacy Register</span>
          </div>
          <p className="text-xs text-muted-foreground">Original controlled substance register (general tracking)</p>
        </button>

        <button onClick={() => setView("reconciliation")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition-colors">
          <div className="flex items-center gap-2 mb-2">
            <BarChart3 className="h-5 w-5 text-gray-500" />
            <span className="text-sm font-semibold">Legacy Reconciliation</span>
          </div>
          <p className="text-xs text-muted-foreground">Monthly balance verification for general controlled substances</p>
        </button>

        <button onClick={() => setView("cdsco")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition-colors">
          <div className="flex items-center gap-2 mb-2">
            <FileSpreadsheet className="h-5 w-5 text-amber-600" />
            <span className="text-sm font-semibold">CDSCO Inspection Report</span>
          </div>
          <p className="text-xs text-muted-foreground">Complete transaction history for any controlled item, printable for inspections</p>
        </button>
      </div>
    </div>
  );
}

function RecallTab() {
  const qc = useQueryClient();
  const [view, setView] = useState<"dashboard" | "list" | "create" | "detail" | "history" | "patientImpact">("dashboard");
  const [selectedRecallId, setSelectedRecallId] = useState<number | null>(null);
  const [statusFilter, setStatusFilter] = useState("all");
  const [severityFilter, setSeverityFilter] = useState("all");
  const [actionDialog, setActionDialog] = useState<any>(null);
  const [historyFrom, setHistoryFrom] = useState("");
  const [historyTo, setHistoryTo] = useState("");

  const [createForm, setCreateForm] = useState({ itemId: "", batchNo: "", recallSource: "manufacturer" as string, reason: "", severity: "major" as string, actionRequired: "quarantine" as string });

  const { data: stats } = useFetch<any>(["recall-stats"], "/inventory/recalls/dashboard/stats");
  const { data: recalls } = useFetch<any[]>(["recalls", statusFilter, severityFilter], `/inventory/recalls?status=${statusFilter}&severity=${severityFilter}`);
  const { data: items } = useFetch<any[]>(["inv-items-list"], "/inventory/items");
  const { data: recallDetail } = useQuery<any>({
    queryKey: ["recall-detail", selectedRecallId],
    queryFn: () => authFetch(`${API}/inventory/recalls/${selectedRecallId}`).then(r => r.json()),
    enabled: !!selectedRecallId,
  });
  const { data: patientImpact } = useQuery<any>({
    queryKey: ["recall-patient-impact", selectedRecallId],
    queryFn: () => authFetch(`${API}/inventory/recalls/${selectedRecallId}/patient-impact`).then(r => r.json()),
    enabled: !!selectedRecallId && view === "patientImpact",
  });
  const { data: historyData } = useQuery<any[]>({
    queryKey: ["recall-history", historyFrom, historyTo],
    queryFn: () => authFetch(`${API}/inventory/recalls/report/history?from=${historyFrom}&to=${historyTo}`).then(r => r.json()),
    enabled: view === "history",
  });

  const selectedItem = items?.find((i: any) => String(i.id) === createForm.itemId);
  const severityColor: Record<string, string> = { critical: "bg-red-600 text-white", major: "bg-amber-500 text-white", minor: "bg-blue-500 text-white" };
  const statusColor: Record<string, string> = { active: "bg-red-100 text-red-700 border-red-300", resolved: "bg-green-100 text-green-700 border-green-300" };
  const actionStatusColor: Record<string, string> = { pending: "bg-amber-100 text-amber-700", actioned: "bg-blue-100 text-blue-700", verified: "bg-green-100 text-green-700" };
  const sourceLabel: Record<string, string> = { vendor: "Vendor", manufacturer: "Manufacturer", regulatory: "Regulatory Authority", internal: "Internal QA" };

  const createRecall = async () => {
    if (!createForm.itemId || !createForm.batchNo || !createForm.reason) return;
    const r = await authFetch(`${API}/inventory/recalls`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ itemId: parseInt(createForm.itemId), batchNo: createForm.batchNo, recallSource: createForm.recallSource, reason: createForm.reason, severity: createForm.severity, actionRequired: createForm.actionRequired }),
    });
    if (r.ok) {
      const data = await r.json();
      qc.invalidateQueries({ queryKey: ["recalls"] });
      qc.invalidateQueries({ queryKey: ["recall-stats"] });
      setSelectedRecallId(data.recall.id);
      setView("detail");
    }
  };

  const submitBranchAction = async () => {
    if (!actionDialog || !selectedRecallId) return;
    const r = await authFetch(`${API}/inventory/recalls/${selectedRecallId}/branch-action`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ branchId: actionDialog.branch_id, qtyQuarantined: parseFloat(actionDialog.qty_quarantined || "0"), qtyReturned: parseFloat(actionDialog.qty_returned || "0"), qtyDestroyed: parseFloat(actionDialog.qty_destroyed || "0"), notes: actionDialog.notes || "" }),
    });
    if (r.ok) { setActionDialog(null); qc.invalidateQueries({ queryKey: ["recall-detail"] }); qc.invalidateQueries({ queryKey: ["recall-stats"] }); }
  };

  const verifyBranch = async (branchId: number) => {
    const r = await authFetch(`${API}/inventory/recalls/${selectedRecallId}/verify-branch`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ branchId }),
    });
    if (r.ok) { qc.invalidateQueries({ queryKey: ["recall-detail"] }); qc.invalidateQueries({ queryKey: ["recall-stats"] }); }
  };

  const resolveRecall = async () => {
    const r = await authFetch(`${API}/inventory/recalls/${selectedRecallId}/resolve`, { method: "PUT", headers: { "Content-Type": "application/json" } });
    if (r.ok) { qc.invalidateQueries({ queryKey: ["recalls"] }); qc.invalidateQueries({ queryKey: ["recall-stats"] }); qc.invalidateQueries({ queryKey: ["recall-detail"] }); }
  };

  const printRecallCertificate = () => {
    if (!recallDetail) return;
    const rc = recallDetail.recall;
    const doc = new jsPDF();
    doc.setFontSize(16);
    doc.text("RECALL CERTIFICATE", 105, 20, { align: "center" });
    doc.setFontSize(10);
    doc.text(`Recall Number: ${rc.recall_number}`, 14, 35);
    doc.text(`Date Issued: ${new Date(rc.issued_date).toLocaleDateString()}`, 14, 42);
    doc.text(`Status: ${rc.status.toUpperCase()}`, 14, 49);
    doc.text(`Severity: ${rc.severity.toUpperCase()}`, 120, 35);
    doc.text(`Source: ${sourceLabel[rc.recall_source] || rc.recall_source}`, 120, 42);
    doc.text(`Action Required: ${rc.action_required.toUpperCase()}`, 120, 49);
    doc.setDrawColor(0); doc.line(14, 54, 196, 54);
    doc.setFontSize(11);
    doc.text("Product Information", 14, 62);
    doc.setFontSize(10);
    doc.text(`Item: ${rc.item_name || "N/A"} (${rc.item_code || "N/A"})`, 14, 69);
    doc.text(`Batch/Lot Number: ${rc.batch_no}`, 14, 76);
    doc.text(`Reason: ${rc.reason}`, 14, 83);
    doc.setFontSize(11);
    doc.text("Branch Action Summary", 14, 96);
    const rows = recallDetail.branchActions.map((a: any) => [
      a.branch_name, String(a.qty_affected), String(a.qty_quarantined), String(a.qty_returned), String(a.qty_destroyed), a.status.toUpperCase(), a.action_taken_by || "-",
    ]);
    autoTable(doc, { startY: 100, head: [["Branch", "Affected", "Quarantined", "Returned", "Destroyed", "Status", "Actioned By"]], body: rows, styles: { fontSize: 8 }, headStyles: { fillColor: [30, 41, 59] } });
    const finalY = (doc as any).lastAutoTable?.finalY || 140;
    doc.setFontSize(9);
    doc.text("Authorized Signature: ____________________", 14, finalY + 20);
    doc.text("Date: ____________________", 120, finalY + 20);
    doc.text(`Generated: ${new Date().toLocaleString()}`, 14, finalY + 35);
    doc.save(`Recall_Certificate_${rc.recall_number}.pdf`);
  };

  const printPatientImpactReport = () => {
    if (!patientImpact) return;
    const rc = patientImpact.recall;
    const doc = new jsPDF();
    doc.setFontSize(16);
    doc.text("PATIENT IMPACT REPORT", 105, 20, { align: "center" });
    doc.setFontSize(10);
    doc.text(`Recall: ${rc.recall_number} | Batch: ${rc.batch_no}`, 14, 35);
    doc.text(`Total Patients Affected: ${patientImpact.totalPatients}`, 14, 42);
    const rows = patientImpact.issuedRecords.map((r: any) => [
      r.patient_name || "N/A", r.department || "N/A", r.branch_name || "N/A", String(r.quantity || ""), new Date(r.issue_date || r.created_at).toLocaleDateString(),
    ]);
    autoTable(doc, { startY: 50, head: [["Patient/Recipient", "Department", "Branch", "Qty Issued", "Date"]], body: rows, styles: { fontSize: 8 }, headStyles: { fillColor: [153, 27, 27] } });
    doc.save(`Patient_Impact_${rc.recall_number}.pdf`);
  };

  if (view === "dashboard") {
    return (
      <div className="space-y-6">
        {stats?.criticalRecalls > 0 && (
          <div className="bg-red-600 text-white p-4 rounded-lg flex items-center gap-3">
            <AlertTriangle className="h-5 w-5 flex-shrink-0" />
            <div>
              <div className="font-semibold">{stats.criticalRecalls} Critical Recall{stats.criticalRecalls > 1 ? "s" : ""} Active</div>
              <div className="text-sm text-red-100">Immediate action required -- critical severity recalls need urgent branch response</div>
            </div>
          </div>
        )}
        <div className="grid grid-cols-4 gap-4">
          <StatCard label="Active Recalls" value={stats?.activeRecalls ?? 0} icon={<RotateCcw className="h-4 w-4" />} variant={stats?.activeRecalls > 0 ? "danger" : undefined} />
          <StatCard label="Critical Recalls" value={stats?.criticalRecalls ?? 0} icon={<AlertTriangle className="h-4 w-4" />} variant={stats?.criticalRecalls > 0 ? "danger" : undefined} />
          <StatCard label="Pending Branch Actions" value={stats?.pendingBranchActions ?? 0} icon={<Clock className="h-4 w-4" />} variant={stats?.pendingBranchActions > 0 ? "warning" : undefined} />
          <StatCard label="Resolved (30d)" value={stats?.resolvedLast30Days ?? 0} icon={<CheckCircle className="h-4 w-4" />} />
        </div>
        <div className="grid grid-cols-3 gap-4">
          <button onClick={() => setView("create")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition">
            <Plus className="h-5 w-5 mb-2 text-red-600" />
            <div className="font-medium text-sm">Create Recall Notice</div>
            <div className="text-xs text-muted-foreground">Issue new product recall</div>
          </button>
          <button onClick={() => setView("list")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition">
            <ClipboardList className="h-5 w-5 mb-2 text-blue-600" />
            <div className="font-medium text-sm">Recall Register</div>
            <div className="text-xs text-muted-foreground">All recalls with branch tracking</div>
          </button>
          <button onClick={() => setView("history")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition">
            <FileText className="h-5 w-5 mb-2 text-gray-600" />
            <div className="font-medium text-sm">Recall History Report</div>
            <div className="text-xs text-muted-foreground">Historical recall data</div>
          </button>
        </div>
        {stats?.recentRecalls?.length > 0 && (
          <div>
            <h3 className="text-sm font-semibold mb-3">Active Recalls</h3>
            <div className="space-y-2">
              {stats.recentRecalls.map((r: any) => (
                <div key={r.id} className={`border rounded-lg p-3 flex items-center justify-between cursor-pointer hover:bg-gray-50 ${r.severity === "critical" ? "border-red-400 bg-red-50" : ""}`} onClick={() => { setSelectedRecallId(r.id); setView("detail"); }}>
                  <div className="flex items-center gap-3">
                    <span className={`text-[10px] font-bold px-2 py-0.5 rounded ${severityColor[r.severity]}`}>{r.severity.toUpperCase()}</span>
                    <div>
                      <div className="text-sm font-medium">{r.item_name} -- Batch {r.batch_no}</div>
                      <div className="text-xs text-muted-foreground">{r.recall_number} | {sourceLabel[r.recall_source]}</div>
                    </div>
                  </div>
                  <ChevronRight className="h-4 w-4 text-gray-400" />
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  if (view === "create") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-2 mb-4">
          <Button variant="ghost" size="sm" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h3 className="text-lg font-semibold">Create Recall Notice</h3>
        </div>
        <div className="grid grid-cols-2 gap-4 max-w-3xl">
          <div>
            <Label>Item</Label>
            <Select value={createForm.itemId} onValueChange={v => setCreateForm(p => ({ ...p, itemId: v, batchNo: "" }))}>
              <SelectTrigger><SelectValue placeholder="Select item" /></SelectTrigger>
              <SelectContent>{items?.map((i: any) => <SelectItem key={i.id} value={String(i.id)}>{i.item_code} - {i.item_name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div>
            <Label>Batch / Lot Number</Label>
            <Input value={createForm.batchNo} onChange={e => setCreateForm(p => ({ ...p, batchNo: e.target.value }))} placeholder="Enter batch number" />
          </div>
          <div>
            <Label>Recall Source</Label>
            <Select value={createForm.recallSource} onValueChange={v => setCreateForm(p => ({ ...p, recallSource: v }))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="vendor">Vendor</SelectItem>
                <SelectItem value="manufacturer">Manufacturer</SelectItem>
                <SelectItem value="regulatory">Regulatory Authority</SelectItem>
                <SelectItem value="internal">Internal QA</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Severity</Label>
            <Select value={createForm.severity} onValueChange={v => setCreateForm(p => ({ ...p, severity: v }))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="critical">Critical</SelectItem>
                <SelectItem value="major">Major</SelectItem>
                <SelectItem value="minor">Minor</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Action Required</Label>
            <Select value={createForm.actionRequired} onValueChange={v => setCreateForm(p => ({ ...p, actionRequired: v }))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="quarantine">Quarantine</SelectItem>
                <SelectItem value="return">Return to Vendor</SelectItem>
                <SelectItem value="destroy">Destroy</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="col-span-2">
            <Label>Reason for Recall</Label>
            <Textarea value={createForm.reason} onChange={e => setCreateForm(p => ({ ...p, reason: e.target.value }))} placeholder="Detailed reason for product recall..." rows={3} />
          </div>
        </div>
        {createForm.severity === "critical" && (
          <div className="bg-red-50 border border-red-300 rounded-lg p-3 max-w-3xl">
            <div className="flex items-center gap-2 text-red-700 text-sm font-medium"><AlertTriangle className="h-4 w-4" />Critical Severity</div>
            <div className="text-xs text-red-600 mt-1">Critical recalls will immediately flag affected batches across all branches. Auto-quarantine will block issuance of matched batches.</div>
          </div>
        )}
        <Button onClick={createRecall} disabled={!createForm.itemId || !createForm.batchNo || !createForm.reason}>
          <Plus className="h-4 w-4 mr-1" />Create Recall Notice
        </Button>
      </div>
    );
  }

  if (view === "list") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-2 mb-2">
          <Button variant="ghost" size="sm" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h3 className="text-lg font-semibold">Recall Register</h3>
        </div>
        <div className="flex gap-3 items-end">
          <div>
            <Label className="text-xs">Status</Label>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-[140px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All</SelectItem>
                <SelectItem value="active">Active</SelectItem>
                <SelectItem value="resolved">Resolved</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Severity</Label>
            <Select value={severityFilter} onValueChange={setSeverityFilter}>
              <SelectTrigger className="w-[140px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All</SelectItem>
                <SelectItem value="critical">Critical</SelectItem>
                <SelectItem value="major">Major</SelectItem>
                <SelectItem value="minor">Minor</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 border-b">
              <tr>
                <th className="text-left p-3 font-medium">Recall #</th>
                <th className="text-left p-3 font-medium">Severity</th>
                <th className="text-left p-3 font-medium">Item</th>
                <th className="text-left p-3 font-medium">Batch</th>
                <th className="text-left p-3 font-medium">Source</th>
                <th className="text-left p-3 font-medium">Action</th>
                <th className="text-left p-3 font-medium">Qty Affected</th>
                <th className="text-left p-3 font-medium">Branch Progress</th>
                <th className="text-left p-3 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {recalls?.map((r: any) => {
                const total = parseInt(r.total_branches) || 0;
                const verified = parseInt(r.verified_branches) || 0;
                const pct = total > 0 ? Math.round((verified / total) * 100) : 0;
                return (
                  <tr key={r.id} className={`border-b hover:bg-gray-50 cursor-pointer ${r.severity === "critical" && r.status === "active" ? "bg-red-50" : ""}`} onClick={() => { setSelectedRecallId(r.id); setView("detail"); }}>
                    <td className="p-3 font-mono text-xs">{r.recall_number}</td>
                    <td className="p-3"><span className={`text-[10px] font-bold px-2 py-0.5 rounded ${severityColor[r.severity]}`}>{r.severity.toUpperCase()}</span></td>
                    <td className="p-3">{r.item_name}<div className="text-xs text-muted-foreground">{r.item_code}</div></td>
                    <td className="p-3 font-mono text-xs">{r.batch_no}</td>
                    <td className="p-3 text-xs">{sourceLabel[r.recall_source]}</td>
                    <td className="p-3 text-xs capitalize">{r.action_required}</td>
                    <td className="p-3 text-right">{parseFloat(r.total_qty_affected).toLocaleString()}</td>
                    <td className="p-3">
                      <div className="flex items-center gap-2">
                        <div className="flex-1 h-2 bg-gray-200 rounded-full overflow-hidden"><div className="h-full bg-green-500 rounded-full" style={{ width: `${pct}%` }} /></div>
                        <span className="text-xs text-muted-foreground">{verified}/{total}</span>
                      </div>
                    </td>
                    <td className="p-3"><span className={`text-[10px] font-medium px-2 py-0.5 rounded border ${statusColor[r.status]}`}>{r.status.toUpperCase()}</span></td>
                  </tr>
                );
              })}
              {(!recalls || recalls.length === 0) && <tr><td colSpan={9} className="p-8 text-center text-muted-foreground">No recalls found</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (view === "detail" && recallDetail) {
    const rc = recallDetail.recall;
    const actions = recallDetail.branchActions || [];
    const affectedActions = actions.filter((a: any) => parseFloat(a.qty_affected) > 0);
    const allVerified = actions.length > 0 && actions.every((a: any) => a.status === "verified");
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={() => setView("list")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
            <h3 className="text-lg font-semibold">Recall Detail</h3>
            <span className={`text-[10px] font-bold px-2 py-0.5 rounded ${severityColor[rc.severity]}`}>{rc.severity.toUpperCase()}</span>
            <span className={`text-[10px] font-medium px-2 py-0.5 rounded border ${statusColor[rc.status]}`}>{rc.status.toUpperCase()}</span>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => setView("patientImpact")}><Eye className="h-3.5 w-3.5 mr-1" />Patient Impact</Button>
            <Button variant="outline" size="sm" onClick={printRecallCertificate}><Printer className="h-3.5 w-3.5 mr-1" />Print Certificate</Button>
            {rc.status === "active" && allVerified && <Button size="sm" onClick={resolveRecall} className="bg-green-600 hover:bg-green-700"><CheckCircle className="h-3.5 w-3.5 mr-1" />Resolve Recall</Button>}
          </div>
        </div>

        {rc.severity === "critical" && rc.status === "active" && (
          <div className="bg-red-600 text-white p-3 rounded-lg flex items-center gap-2 text-sm">
            <AlertTriangle className="h-4 w-4 flex-shrink-0" />
            <span className="font-medium">CRITICAL RECALL ACTIVE -- Affected batches are blocked from issuance across all branches</span>
          </div>
        )}

        <div className="grid grid-cols-2 gap-4">
          <div className="border rounded-lg p-4 space-y-2">
            <h4 className="font-medium text-sm mb-3">Recall Information</h4>
            <div className="grid grid-cols-2 gap-y-2 text-sm">
              <span className="text-muted-foreground">Recall Number</span><span className="font-mono">{rc.recall_number}</span>
              <span className="text-muted-foreground">Issued Date</span><span>{new Date(rc.issued_date).toLocaleDateString()}</span>
              <span className="text-muted-foreground">Source</span><span>{sourceLabel[rc.recall_source]}</span>
              <span className="text-muted-foreground">Action Required</span><span className="capitalize font-medium">{rc.action_required}</span>
              <span className="text-muted-foreground">Created By</span><span>{rc.created_by || "-"}</span>
            </div>
          </div>
          <div className="border rounded-lg p-4 space-y-2">
            <h4 className="font-medium text-sm mb-3">Product Details</h4>
            <div className="grid grid-cols-2 gap-y-2 text-sm">
              <span className="text-muted-foreground">Item Name</span><span>{rc.item_name}</span>
              <span className="text-muted-foreground">Item Code</span><span className="font-mono">{rc.item_code}</span>
              <span className="text-muted-foreground">Batch / Lot</span><span className="font-mono font-medium">{rc.batch_no}</span>
            </div>
            <div className="mt-2">
              <span className="text-xs text-muted-foreground">Reason</span>
              <p className="text-sm mt-1">{rc.reason}</p>
            </div>
          </div>
        </div>

        <div>
          <h4 className="font-medium text-sm mb-3">Branch Action Tracker</h4>
          {affectedActions.length === 0 && <p className="text-sm text-muted-foreground border rounded-lg p-4">No branches have affected stock for this batch.</p>}
          <div className="space-y-2">
            {actions.map((a: any) => {
              const affected = parseFloat(a.qty_affected);
              if (affected === 0 && a.status === "verified") return null;
              const accounted = parseFloat(a.qty_quarantined) + parseFloat(a.qty_returned) + parseFloat(a.qty_destroyed);
              const pct = affected > 0 ? Math.min(100, Math.round((accounted / affected) * 100)) : 100;
              return (
                <div key={a.id} className={`border rounded-lg p-3 ${a.status === "pending" && affected > 0 ? "border-amber-300 bg-amber-50" : ""}`}>
                  <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-sm">{a.branch_name}</span>
                      <span className={`text-[10px] px-2 py-0.5 rounded ${actionStatusColor[a.status]}`}>{a.status.toUpperCase()}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      {a.status === "pending" && affected > 0 && rc.status === "active" && (
                        <Button size="sm" variant="outline" onClick={() => setActionDialog({ ...a })}><FileCheck className="h-3.5 w-3.5 mr-1" />Record Action</Button>
                      )}
                      {a.status === "actioned" && rc.status === "active" && (
                        <Button size="sm" variant="outline" className="text-green-700 border-green-300" onClick={() => verifyBranch(a.branch_id)}><CheckCircle className="h-3.5 w-3.5 mr-1" />Verify</Button>
                      )}
                    </div>
                  </div>
                  <div className="grid grid-cols-5 gap-2 text-xs">
                    <div><span className="text-muted-foreground">Affected</span><div className="font-medium">{affected}</div></div>
                    <div><span className="text-muted-foreground">Quarantined</span><div className="font-medium">{parseFloat(a.qty_quarantined)}</div></div>
                    <div><span className="text-muted-foreground">Returned</span><div className="font-medium">{parseFloat(a.qty_returned)}</div></div>
                    <div><span className="text-muted-foreground">Destroyed</span><div className="font-medium">{parseFloat(a.qty_destroyed)}</div></div>
                    <div><span className="text-muted-foreground">Completion</span>
                      <div className="flex items-center gap-1">
                        <div className="flex-1 h-1.5 bg-gray-200 rounded-full"><div className="h-full bg-green-500 rounded-full" style={{ width: `${pct}%` }} /></div>
                        <span>{pct}%</span>
                      </div>
                    </div>
                  </div>
                  {a.notes && <div className="text-xs text-muted-foreground mt-2">Notes: {a.notes}</div>}
                  {a.action_taken_by && <div className="text-xs text-muted-foreground mt-1">By: {a.action_taken_by} at {a.action_taken_at ? new Date(a.action_taken_at).toLocaleString() : "-"}</div>}
                </div>
              );
            })}
          </div>
        </div>

        <Dialog open={!!actionDialog} onOpenChange={o => !o && setActionDialog(null)}>
          <DialogContent>
            <DialogHeader><DialogTitle>Record Branch Action -- {actionDialog?.branch_name}</DialogTitle></DialogHeader>
            {actionDialog && (
              <div className="space-y-3">
                <div className="bg-gray-50 rounded p-3 text-sm">
                  <div>Affected Qty: <strong>{parseFloat(actionDialog.qty_affected)}</strong></div>
                  <div>Action Required: <strong className="capitalize">{rc.action_required}</strong></div>
                </div>
                <div>
                  <Label>Qty Quarantined</Label>
                  <Input type="number" min="0" value={actionDialog.qty_quarantined} onChange={e => setActionDialog((p: any) => ({ ...p, qty_quarantined: e.target.value }))} />
                </div>
                <div>
                  <Label>Qty Returned to Vendor</Label>
                  <Input type="number" min="0" value={actionDialog.qty_returned} onChange={e => setActionDialog((p: any) => ({ ...p, qty_returned: e.target.value }))} />
                </div>
                <div>
                  <Label>Qty Destroyed</Label>
                  <Input type="number" min="0" value={actionDialog.qty_destroyed} onChange={e => setActionDialog((p: any) => ({ ...p, qty_destroyed: e.target.value }))} />
                </div>
                <div>
                  <Label>Notes</Label>
                  <Textarea value={actionDialog.notes || ""} onChange={e => setActionDialog((p: any) => ({ ...p, notes: e.target.value }))} placeholder="Action details..." />
                </div>
                <Button className="w-full" onClick={submitBranchAction}>Submit Action</Button>
              </div>
            )}
          </DialogContent>
        </Dialog>
      </div>
    );
  }

  if (view === "patientImpact") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={() => setView("detail")}><ArrowLeft className="h-4 w-4 mr-1" />Back to Detail</Button>
            <h3 className="text-lg font-semibold">Patient Impact Report</h3>
          </div>
          {patientImpact?.issuedRecords?.length > 0 && (
            <Button variant="outline" size="sm" onClick={printPatientImpactReport}><Printer className="h-3.5 w-3.5 mr-1" />Print Report</Button>
          )}
        </div>
        {patientImpact && (
          <>
            <div className="bg-red-50 border border-red-300 rounded-lg p-4">
              <div className="text-sm font-medium text-red-800">Recall: {patientImpact.recall.recall_number} -- Batch {patientImpact.recall.batch_no}</div>
              <div className="text-2xl font-bold text-red-700 mt-1">{patientImpact.totalPatients} Patient{patientImpact.totalPatients !== 1 ? "s" : ""} Potentially Affected</div>
              <div className="text-xs text-red-600 mt-1">Based on issue notes referencing this batch number</div>
            </div>
            {patientImpact.issuedRecords.length > 0 ? (
              <div className="border rounded-lg overflow-hidden">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50 border-b">
                    <tr>
                      <th className="text-left p-3 font-medium">Patient / Recipient</th>
                      <th className="text-left p-3 font-medium">Department</th>
                      <th className="text-left p-3 font-medium">Branch</th>
                      <th className="text-left p-3 font-medium">Qty Issued</th>
                      <th className="text-left p-3 font-medium">Date</th>
                    </tr>
                  </thead>
                  <tbody>
                    {patientImpact.issuedRecords.map((r: any, i: number) => (
                      <tr key={i} className="border-b">
                        <td className="p-3">{r.patient_name || "N/A"}</td>
                        <td className="p-3">{r.department || "N/A"}</td>
                        <td className="p-3">{r.branch_name || "N/A"}</td>
                        <td className="p-3">{r.quantity || "-"}</td>
                        <td className="p-3">{new Date(r.issue_date || r.created_at).toLocaleDateString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="border rounded-lg p-8 text-center text-muted-foreground">
                <CheckCircle className="h-8 w-8 mx-auto mb-2 text-green-500" />
                <div className="font-medium">No Patient Impact Found</div>
                <div className="text-sm">No issue notes match this batch number -- no patients received this recalled batch</div>
              </div>
            )}
          </>
        )}
      </div>
    );
  }

  if (view === "history") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-2 mb-2">
          <Button variant="ghost" size="sm" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h3 className="text-lg font-semibold">Recall History Report</h3>
        </div>
        <div className="flex gap-3 items-end">
          <div>
            <Label className="text-xs">From</Label>
            <Input type="date" value={historyFrom} onChange={e => setHistoryFrom(e.target.value)} className="w-[160px]" />
          </div>
          <div>
            <Label className="text-xs">To</Label>
            <Input type="date" value={historyTo} onChange={e => setHistoryTo(e.target.value)} className="w-[160px]" />
          </div>
        </div>
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 border-b">
              <tr>
                <th className="text-left p-3 font-medium">Recall #</th>
                <th className="text-left p-3 font-medium">Severity</th>
                <th className="text-left p-3 font-medium">Item</th>
                <th className="text-left p-3 font-medium">Batch</th>
                <th className="text-left p-3 font-medium">Source</th>
                <th className="text-left p-3 font-medium">Action</th>
                <th className="text-left p-3 font-medium">Qty Affected</th>
                <th className="text-left p-3 font-medium">Issued</th>
                <th className="text-left p-3 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {historyData?.map((r: any) => (
                <tr key={r.id} className="border-b hover:bg-gray-50 cursor-pointer" onClick={() => { setSelectedRecallId(r.id); setView("detail"); }}>
                  <td className="p-3 font-mono text-xs">{r.recall_number}</td>
                  <td className="p-3"><span className={`text-[10px] font-bold px-2 py-0.5 rounded ${severityColor[r.severity]}`}>{r.severity.toUpperCase()}</span></td>
                  <td className="p-3">{r.item_name}</td>
                  <td className="p-3 font-mono text-xs">{r.batch_no}</td>
                  <td className="p-3 text-xs">{sourceLabel[r.recall_source]}</td>
                  <td className="p-3 text-xs capitalize">{r.action_required}</td>
                  <td className="p-3 text-right">{parseFloat(r.total_qty_affected).toLocaleString()}</td>
                  <td className="p-3 text-xs">{new Date(r.issued_date).toLocaleDateString()}</td>
                  <td className="p-3"><span className={`text-[10px] font-medium px-2 py-0.5 rounded border ${statusColor[r.status]}`}>{r.status.toUpperCase()}</span></td>
                </tr>
              ))}
              {(!historyData || historyData.length === 0) && <tr><td colSpan={9} className="p-8 text-center text-muted-foreground">No recall history found for selected date range</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  return <div className="p-4 text-muted-foreground">Loading...</div>;
}

function ColdChainTab() {
  const qc = useQueryClient();
  const [view, setView] = useState<"dashboard" | "zones" | "addZone" | "logs" | "logEntry" | "alerts" | "mappings" | "trend" | "compliance">("dashboard");
  const [trendZoneId, setTrendZoneId] = useState("");
  const [trendDays, setTrendDays] = useState("7");
  const [logZoneId, setLogZoneId] = useState("all");
  const [logDateFrom, setLogDateFrom] = useState("");
  const [logDateTo, setLogDateTo] = useState("");
  const [logBreachOnly, setLogBreachOnly] = useState(false);
  const [complianceZoneId, setComplianceZoneId] = useState("");
  const [complianceDate, setComplianceDate] = useState(new Date().toISOString().split("T")[0]);
  const [complianceData, setComplianceData] = useState<any>(null);
  const [impactZoneId, setImpactZoneId] = useState<number | null>(null);
  const [impactData, setImpactData] = useState<any>(null);
  const [zoneForm, setZoneForm] = useState({ zoneName: "", zoneType: "ambient", minTempCelsius: "", maxTempCelsius: "", minHumidityPercent: "", maxHumidityPercent: "", locationDescription: "" });
  const [entryForm, setEntryForm] = useState({ zoneId: "", temperatureCelsius: "", humidityPercent: "" });
  const [mappingForm, setMappingForm] = useState({ itemId: "", requiredZoneType: "ambient", specialInstructions: "" });
  const [resolveId, setResolveId] = useState<number | null>(null);
  const [resolveAction, setResolveAction] = useState("");

  const { data: stats } = useFetch<any>(["cc-stats"], "/inventory/cold-chain/zones/stats");
  const { data: zones, refetch: refetchZones } = useFetch<any[]>(["cc-zones"], "/inventory/cold-chain/zones");
  const { data: alerts, refetch: refetchAlerts } = useFetch<any[]>(["cc-alerts"], "/inventory/cold-chain/alerts?openOnly=false");
  const openAlerts = (alerts || []).filter((a: any) => !a.resolved_at);
  const { data: mappings, refetch: refetchMappings } = useFetch<any[]>(["cc-mappings"], "/inventory/cold-chain/item-mappings");
  const { data: items } = useFetch<any[]>(["items-list"], "/inventory/items?limit=999");
  const logParams = `${logZoneId !== "all" ? `zoneId=${logZoneId}&` : ""}${logDateFrom ? `dateFrom=${logDateFrom}&` : ""}${logDateTo ? `dateTo=${logDateTo}&` : ""}${logBreachOnly ? "breachOnly=true" : ""}`;
  const { data: tempLogs, refetch: refetchLogs } = useFetch<any[]>(["cc-logs", logZoneId, logDateFrom, logDateTo, String(logBreachOnly)], `/inventory/cold-chain/temperature-logs?${logParams}`);
  const { data: trendData } = useFetch<any[]>(["cc-trend", trendZoneId, trendDays], trendZoneId ? `/inventory/cold-chain/trend/${trendZoneId}?days=${trendDays}` : "");

  const zoneTypeLabel: Record<string, string> = { ambient: "Ambient", refrigerated: "Refrigerated", frozen: "Frozen", controlled_room_temp: "Controlled Room Temp" };
  const zoneTypeColor: Record<string, string> = { ambient: "bg-green-100 text-green-700", refrigerated: "bg-blue-100 text-blue-700", frozen: "bg-indigo-100 text-indigo-700", controlled_room_temp: "bg-amber-100 text-amber-700" };
  const alertTypeLabel: Record<string, string> = { temp_high: "Temp High", temp_low: "Temp Low", humidity_high: "Humidity High", humidity_low: "Humidity Low", sensor_offline: "Sensor Offline" };

  const getZoneStatus = (z: any) => {
    if (!z.latest_reading) return { color: "bg-gray-100 text-gray-500 border-gray-300", label: "No Data", icon: "gray" };
    const r = z.latest_reading;
    const temp = parseFloat(r.temperature_celsius);
    const min = parseFloat(z.min_temp_celsius);
    const max = parseFloat(z.max_temp_celsius);
    if (r.is_breach || (!isNaN(min) && temp < min) || (!isNaN(max) && temp > max)) {
      return { color: "bg-red-50 border-red-400", label: "BREACH", icon: "red" };
    }
    if (!isNaN(min) && !isNaN(max)) {
      const range = max - min;
      if (temp <= min + range * 0.15 || temp >= max - range * 0.15) return { color: "bg-amber-50 border-amber-400", label: "Warning", icon: "yellow" };
    }
    return { color: "bg-green-50 border-green-400", label: "Normal", icon: "green" };
  };

  const createZone = async () => {
    const r = await authFetch(`${API}/inventory/cold-chain/zones`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...zoneForm,
        minTempCelsius: zoneForm.minTempCelsius ? parseFloat(zoneForm.minTempCelsius) : null,
        maxTempCelsius: zoneForm.maxTempCelsius ? parseFloat(zoneForm.maxTempCelsius) : null,
        minHumidityPercent: zoneForm.minHumidityPercent ? parseFloat(zoneForm.minHumidityPercent) : null,
        maxHumidityPercent: zoneForm.maxHumidityPercent ? parseFloat(zoneForm.maxHumidityPercent) : null,
      }),
    });
    if (!r.ok) { const d = await r.json().catch(() => ({})); alert(d.error || "Error"); return; }
    refetchZones(); qc.invalidateQueries({ queryKey: ["cc-stats"] });
    setView("zones"); setZoneForm({ zoneName: "", zoneType: "ambient", minTempCelsius: "", maxTempCelsius: "", minHumidityPercent: "", maxHumidityPercent: "", locationDescription: "" });
  };

  const submitTempLog = async () => {
    if (!entryForm.zoneId || !entryForm.temperatureCelsius) return;
    const r = await authFetch(`${API}/inventory/cold-chain/temperature-logs`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        zoneId: parseInt(entryForm.zoneId),
        temperatureCelsius: parseFloat(entryForm.temperatureCelsius),
        humidityPercent: entryForm.humidityPercent ? parseFloat(entryForm.humidityPercent) : null,
      }),
    });
    if (!r.ok) { alert("Error logging temperature"); return; }
    const d = await r.json();
    if (d.isBreach) {
      alert(`BREACH DETECTED! Temperature is outside acceptable range. Alert(s) created: ${d.alerts.join(", ")}`);
    } else {
      alert("Temperature logged successfully");
    }
    refetchLogs(); refetchZones(); refetchAlerts(); qc.invalidateQueries({ queryKey: ["cc-stats"] });
    setView("logs");
    setEntryForm({ zoneId: "", temperatureCelsius: "", humidityPercent: "" });
  };

  const addMapping = async () => {
    if (!mappingForm.itemId) return;
    const r = await authFetch(`${API}/inventory/cold-chain/item-mappings`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ itemId: parseInt(mappingForm.itemId), requiredZoneType: mappingForm.requiredZoneType, specialInstructions: mappingForm.specialInstructions || undefined }),
    });
    if (!r.ok) { alert("Error"); return; }
    refetchMappings(); qc.invalidateQueries({ queryKey: ["cc-stats"] });
    setMappingForm({ itemId: "", requiredZoneType: "ambient", specialInstructions: "" });
  };

  const removeMapping = async (itemId: number) => {
    if (!confirm("Remove storage zone mapping for this item?")) return;
    await authFetch(`${API}/inventory/cold-chain/item-mappings/${itemId}`, { method: "DELETE" });
    refetchMappings(); qc.invalidateQueries({ queryKey: ["cc-stats"] });
  };

  const resolveAlert = async () => {
    if (!resolveId || !resolveAction) return;
    const r = await authFetch(`${API}/inventory/cold-chain/alerts/${resolveId}/resolve`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ actionTaken: resolveAction }),
    });
    if (!r.ok) { alert("Error"); return; }
    refetchAlerts(); qc.invalidateQueries({ queryKey: ["cc-stats"] });
    setResolveId(null); setResolveAction("");
  };

  const fetchCompliance = async () => {
    if (!complianceZoneId) { alert("Select a zone"); return; }
    const r = await authFetch(`${API}/inventory/cold-chain/compliance-log?zoneId=${complianceZoneId}&date=${complianceDate}`);
    if (!r.ok) { alert("Error"); return; }
    setComplianceData(await r.json());
  };

  const fetchBreachImpact = async (zoneId: number) => {
    setImpactZoneId(zoneId);
    const r = await authFetch(`${API}/inventory/cold-chain/breach-impact/${zoneId}`);
    if (!r.ok) { alert("Error"); return; }
    setImpactData(await r.json());
  };

  const printCompliance = () => {
    if (!complianceData) return;
    const doc = new jsPDF();
    doc.setFontSize(14);
    doc.text("DAILY TEMPERATURE RECORD", 105, 12, { align: "center" });
    doc.setFontSize(9);
    doc.text("(For CDSCO / NABH Compliance)", 105, 18, { align: "center" });
    const zn = complianceData.zone;
    doc.setFontSize(8);
    doc.text(`Zone: ${zn.zone_name} (${zoneTypeLabel[zn.zone_type]})  |  Date: ${complianceData.date}`, 10, 26);
    doc.text(`Acceptable Range: ${zn.min_temp_celsius}°C – ${zn.max_temp_celsius}°C  |  Location: ${zn.location_description || "N/A"}`, 10, 31);
    doc.line(10, 33, 200, 33);

    const rows = (complianceData.logs || []).map((l: any, i: number) => [
      i + 1,
      new Date(l.logged_at).toLocaleTimeString(),
      `${l.temperature_celsius}°C`,
      l.humidity_percent != null ? `${l.humidity_percent}%` : "--",
      l.logged_by === "sensor" ? `Sensor (${l.device_id || ""})` : "Manual",
      l.is_breach ? "YES" : "No",
      l.breach_acknowledged_by || "",
    ]);

    autoTable(doc, {
      startY: 36,
      head: [["#", "Time", "Temp (°C)", "Humidity (%)", "Source", "Breach?", "Acknowledged By"]],
      body: rows,
      theme: "grid",
      styles: { fontSize: 8 },
      headStyles: { fillColor: [0, 0, 0] },
    });

    doc.setFontSize(7);
    const finalY = (doc as any).lastAutoTable.finalY || 100;
    doc.text("Pharmacist Signature: _______________     Store Keeper: _______________     Date: _______________", 10, finalY + 15);
    doc.save(`Temperature_Record_${zn.zone_name.replace(/\s/g, "_")}_${complianceData.date}.pdf`);
  };

  if (view === "addZone") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("zones")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">Add Storage Zone</h2>
        </div>
        <div className="border rounded-lg p-4 space-y-4 max-w-2xl">
          <div className="grid grid-cols-2 gap-3">
            <div><Label className="text-xs">Zone Name *</Label><Input className="h-8 text-xs" value={zoneForm.zoneName} onChange={e => setZoneForm(f => ({ ...f, zoneName: e.target.value }))} /></div>
            <div>
              <Label className="text-xs">Zone Type *</Label>
              <Select value={zoneForm.zoneType} onValueChange={v => setZoneForm(f => ({ ...f, zoneType: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="ambient">Ambient (15–30°C)</SelectItem>
                  <SelectItem value="refrigerated">Refrigerated (2–8°C)</SelectItem>
                  <SelectItem value="frozen">Frozen (-30 to -18°C)</SelectItem>
                  <SelectItem value="controlled_room_temp">Controlled Room Temp (20–25°C)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div><Label className="text-xs">Min Temp (°C)</Label><Input type="number" step="0.1" className="h-8 text-xs" value={zoneForm.minTempCelsius} onChange={e => setZoneForm(f => ({ ...f, minTempCelsius: e.target.value }))} /></div>
            <div><Label className="text-xs">Max Temp (°C)</Label><Input type="number" step="0.1" className="h-8 text-xs" value={zoneForm.maxTempCelsius} onChange={e => setZoneForm(f => ({ ...f, maxTempCelsius: e.target.value }))} /></div>
            <div><Label className="text-xs">Min Humidity (%)</Label><Input type="number" step="0.1" className="h-8 text-xs" value={zoneForm.minHumidityPercent} onChange={e => setZoneForm(f => ({ ...f, minHumidityPercent: e.target.value }))} /></div>
            <div><Label className="text-xs">Max Humidity (%)</Label><Input type="number" step="0.1" className="h-8 text-xs" value={zoneForm.maxHumidityPercent} onChange={e => setZoneForm(f => ({ ...f, maxHumidityPercent: e.target.value }))} /></div>
          </div>
          <div><Label className="text-xs">Location Description</Label><Input className="h-8 text-xs" value={zoneForm.locationDescription} onChange={e => setZoneForm(f => ({ ...f, locationDescription: e.target.value }))} /></div>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={() => setView("zones")}>Cancel</Button>
            <Button size="sm" onClick={createZone} disabled={!zoneForm.zoneName}>Create Zone</Button>
          </div>
        </div>
      </div>
    );
  }

  if (view === "logEntry") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("logs")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">Log Temperature Reading</h2>
        </div>
        <div className="border rounded-lg p-4 space-y-4 max-w-lg">
          <div>
            <Label className="text-xs">Storage Zone *</Label>
            <Select value={entryForm.zoneId} onValueChange={v => setEntryForm(f => ({ ...f, zoneId: v }))}>
              <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select zone" /></SelectTrigger>
              <SelectContent>
                {(zones || []).map((z: any) => (
                  <SelectItem key={z.id} value={String(z.id)}>{z.zone_name} ({zoneTypeLabel[z.zone_type]})</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div><Label className="text-xs">Temperature (°C) *</Label><Input type="number" step="0.1" className="h-8 text-xs" value={entryForm.temperatureCelsius} onChange={e => setEntryForm(f => ({ ...f, temperatureCelsius: e.target.value }))} placeholder="e.g. 4.5" /></div>
            <div><Label className="text-xs">Humidity (%)</Label><Input type="number" step="0.1" className="h-8 text-xs" value={entryForm.humidityPercent} onChange={e => setEntryForm(f => ({ ...f, humidityPercent: e.target.value }))} placeholder="e.g. 55" /></div>
          </div>
          {entryForm.zoneId && (() => {
            const sel = (zones || []).find((z: any) => z.id === parseInt(entryForm.zoneId));
            if (!sel) return null;
            return (
              <div className="text-xs bg-gray-50 rounded p-2">
                Acceptable range: <span className="font-medium">{sel.min_temp_celsius}°C – {sel.max_temp_celsius}°C</span>
                {sel.min_humidity_percent != null && <> | Humidity: <span className="font-medium">{sel.min_humidity_percent}% – {sel.max_humidity_percent}%</span></>}
              </div>
            );
          })()}
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={() => setView("logs")}>Cancel</Button>
            <Button size="sm" onClick={submitTempLog} disabled={!entryForm.zoneId || !entryForm.temperatureCelsius}>Log Reading</Button>
          </div>
        </div>
      </div>
    );
  }

  if (view === "zones") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Button size="sm" variant="ghost" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
            <h2 className="text-lg font-semibold">Storage Zones</h2>
          </div>
          <Button size="sm" onClick={() => setView("addZone")}><Plus className="h-3.5 w-3.5 mr-1" />Add Zone</Button>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {(zones || []).map((z: any) => {
            const status = getZoneStatus(z);
            const r = z.latest_reading;
            return (
              <div key={z.id} className={`border-2 rounded-lg p-4 ${status.color}`}>
                <div className="flex items-center justify-between mb-2">
                  <div>
                    <h3 className="text-sm font-semibold">{z.zone_name}</h3>
                    <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium mt-0.5 ${zoneTypeColor[z.zone_type]}`}>{zoneTypeLabel[z.zone_type]}</span>
                  </div>
                  <div className="text-right">
                    {r ? (
                      <>
                        <span className={`text-2xl font-bold ${status.icon === "red" ? "text-red-600" : status.icon === "yellow" ? "text-amber-600" : "text-green-700"}`}>
                          {parseFloat(r.temperature_celsius).toFixed(1)}°C
                        </span>
                        {r.humidity_percent != null && <div className="text-xs text-muted-foreground">{parseFloat(r.humidity_percent).toFixed(0)}% RH</div>}
                      </>
                    ) : <span className="text-xs text-muted-foreground">No readings</span>}
                  </div>
                </div>
                <div className="text-xs text-muted-foreground space-y-0.5">
                  <div>Range: {z.min_temp_celsius}°C – {z.max_temp_celsius}°C</div>
                  {z.location_description && <div>{z.location_description}</div>}
                  {r && <div>Last: {new Date(r.logged_at).toLocaleString()}</div>}
                </div>
                <div className="flex gap-2 mt-2">
                  {parseInt(z.open_alerts) > 0 && (
                    <span className="text-[10px] bg-red-200 text-red-800 px-1.5 py-0.5 rounded font-medium">{z.open_alerts} alert(s)</span>
                  )}
                  <span className="text-[10px] bg-blue-100 text-blue-700 px-1.5 py-0.5 rounded">{z.mapped_items_count} items</span>
                </div>
                <div className="flex gap-1 mt-2">
                  <Button size="sm" variant="outline" className="h-6 text-[10px]" onClick={() => { setTrendZoneId(String(z.id)); setView("trend"); }}>Trend</Button>
                  {status.icon === "red" && <Button size="sm" variant="outline" className="h-6 text-[10px] text-red-600 border-red-300" onClick={() => fetchBreachImpact(z.id)}>Impact</Button>}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  if (view === "logs") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Button size="sm" variant="ghost" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
            <h2 className="text-lg font-semibold">Temperature Logs</h2>
          </div>
          <Button size="sm" onClick={() => setView("logEntry")}><Plus className="h-3.5 w-3.5 mr-1" />Log Reading</Button>
        </div>
        <div className="flex gap-3 items-end flex-wrap">
          <div className="w-44">
            <Label className="text-xs">Zone</Label>
            <Select value={logZoneId} onValueChange={setLogZoneId}>
              <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Zones</SelectItem>
                {(zones || []).map((z: any) => <SelectItem key={z.id} value={String(z.id)}>{z.zone_name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div><Label className="text-xs">From</Label><Input type="date" className="h-8 text-xs w-36" value={logDateFrom} onChange={e => setLogDateFrom(e.target.value)} /></div>
          <div><Label className="text-xs">To</Label><Input type="date" className="h-8 text-xs w-36" value={logDateTo} onChange={e => setLogDateTo(e.target.value)} /></div>
          <label className="flex items-center gap-1 text-xs cursor-pointer">
            <input type="checkbox" checked={logBreachOnly} onChange={e => setLogBreachOnly(e.target.checked)} />
            Breaches only
          </label>
        </div>
        <div className="border rounded-lg overflow-hidden">
          <div className="overflow-x-auto max-h-[500px] overflow-y-auto">
            <table className="w-full text-xs">
              <thead className="bg-gray-900 text-white sticky top-0">
                <tr>
                  <th className="text-left px-2 py-2 font-medium">Time</th>
                  <th className="text-left px-2 py-2 font-medium">Zone</th>
                  <th className="text-center px-2 py-2 font-medium">Type</th>
                  <th className="text-right px-2 py-2 font-medium">Temp (°C)</th>
                  <th className="text-right px-2 py-2 font-medium">Humidity (%)</th>
                  <th className="text-center px-2 py-2 font-medium">Source</th>
                  <th className="text-center px-2 py-2 font-medium">Range</th>
                  <th className="text-center px-2 py-2 font-medium">Breach</th>
                  <th className="text-left px-2 py-2 font-medium">Acknowledged</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {(tempLogs || []).map((l: any) => (
                  <tr key={l.id} className={`hover:bg-gray-50 ${l.is_breach ? "bg-red-50" : ""}`}>
                    <td className="px-2 py-1.5 whitespace-nowrap">{new Date(l.logged_at).toLocaleString()}</td>
                    <td className="px-2 py-1.5">{l.zone_name}</td>
                    <td className="px-2 py-1.5 text-center"><span className={`inline-block px-1.5 py-0.5 rounded text-[9px] font-medium ${zoneTypeColor[l.zone_type]}`}>{zoneTypeLabel[l.zone_type]}</span></td>
                    <td className={`px-2 py-1.5 text-right font-medium ${l.is_breach ? "text-red-600" : ""}`}>{parseFloat(l.temperature_celsius).toFixed(1)}</td>
                    <td className="px-2 py-1.5 text-right">{l.humidity_percent != null ? parseFloat(l.humidity_percent).toFixed(0) : "--"}</td>
                    <td className="px-2 py-1.5 text-center text-[10px]">{l.logged_by === "sensor" ? `Sensor${l.device_id ? ` (${l.device_id})` : ""}` : "Manual"}</td>
                    <td className="px-2 py-1.5 text-center text-[10px] text-muted-foreground">{l.min_temp_celsius}–{l.max_temp_celsius}°C</td>
                    <td className="px-2 py-1.5 text-center">{l.is_breach ? <AlertTriangle className="h-3.5 w-3.5 text-red-500 mx-auto" /> : <CheckCircle className="h-3.5 w-3.5 text-green-500 mx-auto" />}</td>
                    <td className="px-2 py-1.5 text-[10px]">{l.breach_acknowledged_by ? `${l.breach_acknowledged_by} @ ${new Date(l.breach_acknowledged_at).toLocaleString()}` : (l.is_breach ? <span className="text-red-600 font-medium">Pending</span> : "")}</td>
                  </tr>
                ))}
                {(tempLogs || []).length === 0 && <tr><td colSpan={9} className="px-3 py-8 text-center text-muted-foreground">No temperature logs found</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  if (view === "alerts") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">Cold Chain Alerts</h2>
        </div>
        <div className="space-y-2">
          {(alerts || []).map((a: any) => (
            <div key={a.id} className={`border rounded-lg p-3 ${a.resolved_at ? "bg-gray-50" : "bg-red-50 border-red-300"}`}>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <AlertTriangle className={`h-4 w-4 ${a.resolved_at ? "text-gray-400" : "text-red-500"}`} />
                  <span className="text-sm font-semibold">{alertTypeLabel[a.alert_type] || a.alert_type}</span>
                  <span className="text-xs text-muted-foreground">-- {a.zone_name}</span>
                  {a.temperature_logged != null && <span className="text-xs font-medium text-red-600">{a.temperature_logged}°C</span>}
                  {a.humidity_logged != null && <span className="text-xs text-muted-foreground">({a.humidity_logged}% RH)</span>}
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">{new Date(a.triggered_at).toLocaleString()}</span>
                  {a.resolved_at ? (
                    <span className="text-[10px] bg-green-100 text-green-700 px-1.5 py-0.5 rounded">Resolved</span>
                  ) : (
                    <Button size="sm" variant="outline" className="h-6 text-[10px]" onClick={() => setResolveId(a.id)}>Resolve</Button>
                  )}
                </div>
              </div>
              {a.resolved_at && a.action_taken && <div className="mt-1 text-xs text-muted-foreground">Action: {a.action_taken}</div>}
              {a.affected_items && Array.isArray(a.affected_items) && a.affected_items.length > 0 && (
                <div className="mt-1 text-xs text-red-700">Affected items: {a.affected_items.map((i: any) => i.name).join(", ")}</div>
              )}
            </div>
          ))}
          {(alerts || []).length === 0 && <div className="text-center py-8 text-muted-foreground text-sm">No alerts</div>}
        </div>

        {resolveId && (
          <Dialog open={true} onOpenChange={() => setResolveId(null)}>
            <DialogContent>
              <DialogHeader><DialogTitle>Resolve Alert</DialogTitle></DialogHeader>
              <div className="space-y-3">
                <div><Label className="text-xs">Action Taken *</Label><Textarea className="text-xs" rows={3} value={resolveAction} onChange={e => setResolveAction(e.target.value)} placeholder="Describe the corrective action taken..." /></div>
                <div className="flex justify-end gap-2">
                  <Button size="sm" variant="outline" onClick={() => setResolveId(null)}>Cancel</Button>
                  <Button size="sm" onClick={resolveAlert} disabled={!resolveAction}>Resolve</Button>
                </div>
              </div>
            </DialogContent>
          </Dialog>
        )}
      </div>
    );
  }

  if (view === "mappings") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">Item Storage Zone Mappings</h2>
        </div>
        <div className="border rounded-lg p-3 bg-gray-50 max-w-2xl">
          <h3 className="text-xs font-semibold mb-2">Map Item to Required Storage Zone</h3>
          <div className="flex gap-2 items-end">
            <div className="flex-1">
              <Label className="text-xs">Item</Label>
              <Select value={mappingForm.itemId} onValueChange={v => setMappingForm(f => ({ ...f, itemId: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select item" /></SelectTrigger>
                <SelectContent>
                  {(Array.isArray(items) ? items : (items as any)?.items || []).map((i: any) => (
                    <SelectItem key={i.id} value={String(i.id)}>{i.name} ({i.item_code})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="w-44">
              <Label className="text-xs">Required Zone Type</Label>
              <Select value={mappingForm.requiredZoneType} onValueChange={v => setMappingForm(f => ({ ...f, requiredZoneType: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="ambient">Ambient</SelectItem>
                  <SelectItem value="refrigerated">Refrigerated</SelectItem>
                  <SelectItem value="frozen">Frozen</SelectItem>
                  <SelectItem value="controlled_room_temp">Controlled Room Temp</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <Button size="sm" onClick={addMapping} disabled={!mappingForm.itemId}><Plus className="h-3.5 w-3.5" /></Button>
          </div>
          <div className="mt-2">
            <Label className="text-xs">Special Instructions</Label>
            <Input className="h-8 text-xs" value={mappingForm.specialInstructions} onChange={e => setMappingForm(f => ({ ...f, specialInstructions: e.target.value }))} placeholder="e.g. Do not freeze" />
          </div>
        </div>
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-gray-50">
              <tr>
                <th className="text-left px-3 py-2 font-medium">Item</th>
                <th className="text-left px-3 py-2 font-medium">Code</th>
                <th className="text-center px-3 py-2 font-medium">Required Zone</th>
                <th className="text-left px-3 py-2 font-medium">Special Instructions</th>
                <th className="px-3 py-2"></th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {(mappings || []).map((m: any) => (
                <tr key={m.id} className="hover:bg-gray-50">
                  <td className="px-3 py-2">{m.item_name}</td>
                  <td className="px-3 py-2 font-mono text-[10px]">{m.item_code}</td>
                  <td className="px-3 py-2 text-center"><span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${zoneTypeColor[m.required_zone_type]}`}>{zoneTypeLabel[m.required_zone_type]}</span></td>
                  <td className="px-3 py-2 text-[10px] text-muted-foreground">{m.special_instructions || "--"}</td>
                  <td className="px-3 py-2"><Button size="sm" variant="ghost" className="h-6 text-[10px] text-red-600" onClick={() => removeMapping(m.item_id)}><X className="h-3 w-3" /></Button></td>
                </tr>
              ))}
              {(mappings || []).length === 0 && <tr><td colSpan={5} className="px-3 py-8 text-center text-muted-foreground">No item mappings configured</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (view === "trend") {
    const selectedZone = (zones || []).find((z: any) => z.id === parseInt(trendZoneId));
    const chartData = (trendData || []).map((d: any) => ({
      time: new Date(d.logged_at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }),
      temp: parseFloat(d.temperature_celsius),
      humidity: d.humidity_percent != null ? parseFloat(d.humidity_percent) : null,
      min: parseFloat(d.min_temp_celsius),
      max: parseFloat(d.max_temp_celsius),
    }));

    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("zones")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">Temperature Trend{selectedZone ? `: ${selectedZone.zone_name}` : ""}</h2>
        </div>
        <div className="flex gap-3 items-end">
          <div className="w-48">
            <Label className="text-xs">Zone</Label>
            <Select value={trendZoneId} onValueChange={setTrendZoneId}>
              <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select zone" /></SelectTrigger>
              <SelectContent>
                {(zones || []).map((z: any) => <SelectItem key={z.id} value={String(z.id)}>{z.zone_name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="w-24">
            <Label className="text-xs">Period</Label>
            <Select value={trendDays} onValueChange={setTrendDays}>
              <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="7">7 days</SelectItem>
                <SelectItem value="30">30 days</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        {chartData.length > 0 ? (
          <div className="border rounded-lg p-4">
            <ResponsiveContainer width="100%" height={320}>
              <LineChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="time" tick={{ fontSize: 10 }} angle={-30} textAnchor="end" height={60} />
                <YAxis tick={{ fontSize: 10 }} domain={["auto", "auto"]} />
                <Tooltip contentStyle={{ fontSize: 11 }} />
                <Line type="monotone" dataKey="temp" stroke="#2563eb" strokeWidth={2} name="Temperature (°C)" dot={{ r: 2 }} />
                {selectedZone && <ReferenceLine y={parseFloat(selectedZone.min_temp_celsius)} stroke="#ef4444" strokeDasharray="5 5" label={{ value: `Min ${selectedZone.min_temp_celsius}°C`, fontSize: 10, fill: "#ef4444" }} />}
                {selectedZone && <ReferenceLine y={parseFloat(selectedZone.max_temp_celsius)} stroke="#ef4444" strokeDasharray="5 5" label={{ value: `Max ${selectedZone.max_temp_celsius}°C`, fontSize: 10, fill: "#ef4444" }} />}
              </LineChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <div className="text-center py-8 text-muted-foreground text-sm">No data for selected period</div>
        )}
      </div>
    );
  }

  if (view === "compliance") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">Daily Temperature Compliance Log</h2>
        </div>
        <div className="border rounded-lg p-3 bg-gray-50 flex gap-3 items-end">
          <div className="w-48">
            <Label className="text-xs">Zone *</Label>
            <Select value={complianceZoneId} onValueChange={setComplianceZoneId}>
              <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select zone" /></SelectTrigger>
              <SelectContent>
                {(zones || []).map((z: any) => <SelectItem key={z.id} value={String(z.id)}>{z.zone_name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div><Label className="text-xs">Date</Label><Input type="date" className="h-8 text-xs w-36" value={complianceDate} onChange={e => setComplianceDate(e.target.value)} /></div>
          <Button size="sm" onClick={fetchCompliance}>Generate</Button>
          {complianceData && <Button size="sm" variant="outline" onClick={printCompliance}><Printer className="h-3.5 w-3.5 mr-1" />Print PDF</Button>}
        </div>
        {complianceData && (
          <div className="space-y-2">
            <div className="text-xs text-muted-foreground">
              {complianceData.zone.zone_name} | {zoneTypeLabel[complianceData.zone.zone_type]} |
              Range: {complianceData.zone.min_temp_celsius}°C – {complianceData.zone.max_temp_celsius}°C |
              {complianceData.logs.length} reading(s)
            </div>
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-xs">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="text-left px-3 py-2 font-medium">#</th>
                    <th className="text-left px-3 py-2 font-medium">Time</th>
                    <th className="text-right px-3 py-2 font-medium">Temp (°C)</th>
                    <th className="text-right px-3 py-2 font-medium">Humidity (%)</th>
                    <th className="text-center px-3 py-2 font-medium">Source</th>
                    <th className="text-center px-3 py-2 font-medium">Breach</th>
                    <th className="text-left px-3 py-2 font-medium">Acknowledged</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {(complianceData.logs || []).map((l: any, i: number) => (
                    <tr key={l.id} className={l.is_breach ? "bg-red-50" : ""}>
                      <td className="px-3 py-2">{i + 1}</td>
                      <td className="px-3 py-2">{new Date(l.logged_at).toLocaleTimeString()}</td>
                      <td className={`px-3 py-2 text-right font-medium ${l.is_breach ? "text-red-600" : ""}`}>{parseFloat(l.temperature_celsius).toFixed(1)}</td>
                      <td className="px-3 py-2 text-right">{l.humidity_percent != null ? parseFloat(l.humidity_percent).toFixed(0) : "--"}</td>
                      <td className="px-3 py-2 text-center">{l.logged_by}</td>
                      <td className="px-3 py-2 text-center">{l.is_breach ? <AlertTriangle className="h-3.5 w-3.5 text-red-500 mx-auto" /> : <CheckCircle className="h-3.5 w-3.5 text-green-500 mx-auto" />}</td>
                      <td className="px-3 py-2 text-[10px]">{l.breach_acknowledged_by || ""}</td>
                    </tr>
                  ))}
                  {(complianceData.logs || []).length === 0 && <tr><td colSpan={7} className="px-3 py-8 text-center text-muted-foreground">No readings for this date</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">Cold Chain & Storage Condition Tracking</h2>
          <p className="text-xs text-muted-foreground">Monitor storage zones, temperature compliance, and cold chain integrity</p>
        </div>
      </div>

      {stats && (
        <div className="grid grid-cols-3 gap-3">
          <StatCard label="Storage Zones" value={stats.total_zones} icon={<Thermometer className="h-4 w-4 text-blue-500" />} />
          <StatCard label="Breaches (24h)" value={stats.breaches_24h} icon={<AlertTriangle className="h-4 w-4 text-red-500" />} variant={parseInt(stats.breaches_24h) > 0 ? "danger" : ""} />
          <StatCard label="Readings Today" value={stats.readings_today} icon={<Activity className="h-4 w-4 text-green-500" />} />
        </div>
      )}

      {openAlerts.length > 0 && (
        <div className="border border-red-300 rounded-lg p-3 bg-red-50">
          <div className="flex items-center gap-2 mb-2">
            <AlertTriangle className="h-4 w-4 text-red-600" />
            <span className="text-xs font-semibold text-red-800">Active Cold Chain Alerts ({openAlerts.length})</span>
          </div>
          <div className="space-y-1">
            {openAlerts.slice(0, 5).map((a: any) => (
              <div key={a.id} className="flex items-center justify-between text-xs bg-white rounded px-2 py-1">
                <span>{alertTypeLabel[a.alert_type]} -- {a.zone_name} {a.temperature_logged != null ? `(${a.temperature_logged}°C)` : ""}</span>
                <span className="text-red-600 font-medium">{new Date(a.triggered_at).toLocaleString()}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
        <button onClick={() => setView("zones")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition-colors">
          <div className="flex items-center gap-2 mb-2">
            <Thermometer className="h-5 w-5 text-blue-500" />
            <span className="text-sm font-semibold">Storage Zones</span>
          </div>
          <p className="text-xs text-muted-foreground">View all zones with current temperature status (Green/Yellow/Red)</p>
          <div className="mt-2"><span className="text-[10px] bg-blue-100 text-blue-700 px-1.5 py-0.5 rounded">{stats?.total_zones || 0} Zones</span></div>
        </button>

        <button onClick={() => setView("logs")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition-colors">
          <div className="flex items-center gap-2 mb-2">
            <ClipboardList className="h-5 w-5 text-green-600" />
            <span className="text-sm font-semibold">Temperature Logs</span>
          </div>
          <p className="text-xs text-muted-foreground">View and log temperature readings (4x daily manual monitoring)</p>
          <div className="mt-2"><span className="text-[10px] bg-green-100 text-green-700 px-1.5 py-0.5 rounded">{stats?.readings_today || 0} today</span></div>
        </button>

        <button onClick={() => setView("alerts")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition-colors">
          <div className="flex items-center gap-2 mb-2">
            <Bell className="h-5 w-5 text-red-500" />
            <span className="text-sm font-semibold">Breach Alerts</span>
          </div>
          <p className="text-xs text-muted-foreground">Alert timeline with acknowledgement and resolution tracking</p>
          <div className="mt-2"><span className="text-[10px] bg-red-100 text-red-700 px-1.5 py-0.5 rounded">{stats?.open_alerts || 0} open</span></div>
        </button>

        <button onClick={() => setView("mappings")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition-colors">
          <div className="flex items-center gap-2 mb-2">
            <Link className="h-5 w-5 text-violet-500" />
            <span className="text-sm font-semibold">Item Zone Mappings</span>
          </div>
          <p className="text-xs text-muted-foreground">Map items to required storage zone types for GRN validation</p>
          <div className="mt-2"><span className="text-[10px] bg-violet-100 text-violet-700 px-1.5 py-0.5 rounded">{stats?.mapped_items || 0} items</span></div>
        </button>

        <button onClick={() => setView("compliance")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition-colors">
          <div className="flex items-center gap-2 mb-2">
            <FileCheck className="h-5 w-5 text-amber-600" />
            <span className="text-sm font-semibold">Compliance Log</span>
          </div>
          <p className="text-xs text-muted-foreground">Print daily temperature record for CDSCO/NABH audit</p>
        </button>
      </div>

      {impactData && impactZoneId && (
        <Dialog open={true} onOpenChange={() => { setImpactData(null); setImpactZoneId(null); }}>
          <DialogContent className="max-w-2xl">
            <DialogHeader><DialogTitle>Breach Impact Assessment -- {impactData.zone.zone_name}</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div className="text-xs text-muted-foreground">
                Zone type: {zoneTypeLabel[impactData.zone.zone_type]} | Range: {impactData.zone.min_temp_celsius}°C – {impactData.zone.max_temp_celsius}°C
              </div>
              {impactData.recentBreaches.length > 0 && (
                <div className="border rounded p-2 bg-red-50">
                  <h4 className="text-xs font-semibold text-red-700 mb-1">Recent Breaches</h4>
                  {impactData.recentBreaches.map((b: any) => (
                    <div key={b.id} className="text-xs">{new Date(b.logged_at).toLocaleString()} -- {b.temperature_celsius}°C</div>
                  ))}
                </div>
              )}
              <div className="border rounded-lg overflow-hidden">
                <table className="w-full text-xs">
                  <thead className="bg-gray-50">
                    <tr>
                      <th className="text-left px-2 py-2 font-medium">Item</th>
                      <th className="text-left px-2 py-2 font-medium">Batch</th>
                      <th className="text-right px-2 py-2 font-medium">Qty</th>
                      <th className="text-left px-2 py-2 font-medium">Expiry</th>
                      <th className="text-left px-2 py-2 font-medium">Recommended Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {(impactData.affectedBatches || []).map((b: any, i: number) => (
                      <tr key={i}>
                        <td className="px-2 py-1.5">{b.item_name}</td>
                        <td className="px-2 py-1.5 font-mono text-[10px]">{b.batch_no || "--"}</td>
                        <td className="px-2 py-1.5 text-right">{b.current_qty || "--"}</td>
                        <td className="px-2 py-1.5">{b.expiry_date ? new Date(b.expiry_date).toLocaleDateString() : "--"}</td>
                        <td className="px-2 py-1.5">
                          <span className={`inline-block px-1.5 py-0.5 rounded text-[9px] font-medium ${
                            b.recommended_action === "quarantine" ? "bg-amber-100 text-amber-700" : "bg-blue-100 text-blue-700"
                          }`}>{b.recommended_action === "quarantine" ? "Quarantine" : "Continue w/ Documentation"}</span>
                        </td>
                      </tr>
                    ))}
                    {(impactData.affectedBatches || []).length === 0 && <tr><td colSpan={5} className="px-3 py-4 text-center text-muted-foreground">No affected batches found</td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

function ReportsTab() {
  const [activeReport, setActiveReport] = useState<string | null>(null);
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [reportData, setReportData] = useState<any>(null);
  const [reportError, setReportError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const { data: opts } = useFetch<any>(["report-filter-options"], "/inventory/reports/filter-options");

  const setFilter = (key: string, val: string) => setFilters(prev => ({ ...prev, [key]: val }));

  const gstApiPath = (rpt: string) => {
    const gstPaths: Record<string, string> = {
      "purchase-register": "inventory/reports/purchase-register",
      "purchase-register-hsn": "inventory/reports/purchase-register-hsn",
      "itc-tracking": "inventory/gst/itc",
      "itc-summary": "inventory/gst/itc-summary",
      "gst-rate-summary": "inventory/gst/rate-summary",
      "hsn-item-map": "inventory/gst/hsn-items",
    };
    return gstPaths[rpt] || `inventory/reports/${rpt}`;
  };

  const runReport = async (reportId?: string) => {
    const rpt = reportId || activeReport;
    if (!rpt) return;
    setLoading(true);
    try {
      const params = new URLSearchParams();
      Object.entries(filters).forEach(([k, v]) => { if (v && v !== "all") params.set(k, v); });
      const resp = await authFetch(`${API}/${gstApiPath(rpt)}?${params}`);
      if (!resp.ok) throw new Error("Failed");
      setReportData(await resp.json());
      setReportError(null);
    } catch { setReportData(null); setReportError("Failed to generate report. Please check your filters and try again."); }
    setLoading(false);
  };

  const selectReport = (id: string) => {
    setActiveReport(id);
    setFilters({});
    setReportData(null);
    setReportError(null);
  };

  const branches = opts?.branches || [];
  const vendors = opts?.vendors || [];
  const departments = opts?.departments || [];
  const categories = opts?.categories || [];

  if (!activeReport) {
    return (
      <div className="space-y-6">
        <div className="space-y-3">
          <h2 className="text-base font-semibold">Standard Reports</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {REPORT_LIST.map(r => (
              <button key={r.id} onClick={() => selectReport(r.id)} className="text-left border rounded-lg p-4 hover:border-blue-400 hover:bg-blue-50/30 transition-all group">
                <h3 className="text-sm font-semibold group-hover:text-blue-700">{r.label}</h3>
                <p className="text-xs text-muted-foreground mt-1 leading-relaxed">{r.desc}</p>
              </button>
            ))}
          </div>
        </div>
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold">GST Compliance</h2>
            <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-green-100 text-green-800">Indian GST</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {GST_REPORT_LIST.map(r => (
              <button key={r.id} onClick={() => selectReport(r.id)} className="text-left border rounded-lg p-4 hover:border-green-400 hover:bg-green-50/30 transition-all group border-green-100">
                <h3 className="text-sm font-semibold group-hover:text-green-700">{r.label}</h3>
                <p className="text-xs text-muted-foreground mt-1 leading-relaxed">{r.desc}</p>
              </button>
            ))}
          </div>
        </div>
      </div>
    );
  }

  const rptMeta = REPORT_LIST.find(r => r.id === activeReport) || GST_REPORT_LIST.find(r => r.id === activeReport);
  const rows = Array.isArray(reportData) ? reportData : reportData?.rows || [];
  const summary = reportData?.summary;

  const currentColumns: ReportColumn[] = (() => {
    switch (activeReport) {
      case "stock-ledger": return [
        { key: "transaction_date", label: "Date" },
        { key: "item_code", label: "Code" },
        { key: "item_name", label: "Item" },
        { key: "transaction_type", label: "Type" },
        { key: "batch_no", label: "Batch" },
        { key: "opening_qty", label: "Opening", align: "right" },
        { key: "quantity_in", label: "In", align: "right" },
        { key: "quantity_out", label: "Out", align: "right" },
        { key: "closing_qty", label: "Closing", align: "right" },
        { key: "unit_cost", label: "Rate", align: "right" },
        { key: "total_value", label: "Value", align: "right" },
        { key: "branch_name", label: "Branch" },
        { key: "remarks", label: "Remarks" },
      ];
      case "stock-statement": return [
        { key: "item_code", label: "Code" },
        { key: "item_name", label: "Item" },
        { key: "item_type", label: "Type" },
        { key: "category_name", label: "Category" },
        { key: "batch_no", label: "Batch" },
        { key: "expiry_date", label: "Expiry" },
        { key: "current_qty", label: "Qty", align: "right" },
        { key: "unit", label: "Unit" },
        { key: "unit_cost", label: "Unit Cost", align: "right" },
        { key: "stock_value", label: "Value", align: "right" },
        { key: "branch_name", label: "Branch" },
      ];
      case "expiry": return [
        { key: "item_code", label: "Code" },
        { key: "item_name", label: "Item" },
        { key: "batch_no", label: "Batch" },
        { key: "expiry_date", label: "Expiry Date" },
        { key: "days_remaining", label: "Days Left", align: "right" },
        { key: "risk_status", label: "Risk" },
        { key: "current_qty", label: "Qty", align: "right" },
        { key: "at_risk_value", label: "At-Risk Value", align: "right" },
        { key: "branch_name", label: "Branch" },
      ];
      case "indent-status": return [
        { key: "indent_number", label: "Indent #" },
        { key: "request_date", label: "Date" },
        { key: "department_name", label: "Department" },
        { key: "item_count", label: "Items", align: "right" },
        { key: "priority", label: "Priority" },
        { key: "status", label: "Status" },
        { key: "requested_by", label: "Requested By" },
        { key: "approved_by", label: "Approved By" },
        { key: "branch_name", label: "Branch" },
      ];
      case "po-status": return [
        { key: "po_number", label: "PO #" },
        { key: "order_date", label: "Order Date" },
        { key: "vendor_name", label: "Vendor" },
        { key: "item_count", label: "Items", align: "right" },
        { key: "total_amount", label: "Amount", align: "right" },
        { key: "grand_total", label: "Grand Total", align: "right" },
        { key: "status", label: "Status" },
        { key: "grn_count", label: "GRNs", align: "right" },
        { key: "expected_delivery_date", label: "Expected Delivery" },
        { key: "branch_name", label: "Branch" },
      ];
      case "grn": return [
        { key: "grn_number", label: "GRN #" },
        { key: "receive_date", label: "Receive Date" },
        { key: "vendor_name", label: "Vendor" },
        { key: "po_number", label: "PO #" },
        { key: "invoice_number", label: "Invoice #" },
        { key: "invoice_date", label: "Invoice Date" },
        { key: "invoice_amount", label: "Amount", align: "right" },
        { key: "item_count", label: "Items", align: "right" },
        { key: "qc_status", label: "QC" },
        { key: "status", label: "Status" },
        { key: "branch_name", label: "Branch" },
      ];
      case "issue": return [
        { key: "issue_number", label: "Issue #" },
        { key: "issue_date", label: "Date" },
        { key: "issue_type", label: "Type" },
        { key: "department_name", label: "Department" },
        { key: "patient_name", label: "Patient" },
        { key: "item_count_calc", label: "Items", align: "right" },
        { key: "total_qty_calc", label: "Total Qty", align: "right" },
        { key: "issued_by", label: "Issued By" },
        { key: "status", label: "Status" },
        { key: "branch_name", label: "Branch" },
      ];
      case "slow-moving": return [
        { key: "item_code", label: "Code" },
        { key: "item_name", label: "Item" },
        { key: "category_name", label: "Category" },
        { key: "item_type", label: "Type" },
        { key: "current_qty", label: "Qty", align: "right" },
        { key: "unit", label: "Unit" },
        { key: "unit_cost", label: "Unit Cost", align: "right" },
        { key: "stock_value", label: "Value", align: "right" },
        { key: "movement_status", label: "Status" },
        { key: "last_movement_date", label: "Last Movement" },
        { key: "branch_name", label: "Branch" },
      ];
      case "transfer": return [
        { key: "transfer_number", label: "Transfer #" },
        { key: "transfer_date", label: "Date" },
        { key: "transfer_type", label: "Type" },
        { key: "from_branch_name", label: "From Branch" },
        { key: "to_branch_name", label: "To Branch" },
        { key: "from_department", label: "From Dept" },
        { key: "to_department", label: "To Dept" },
        { key: "status", label: "Status" },
        { key: "requested_by", label: "Requested By" },
      ];
      case "disposal": return [
        { key: "disposal_number", label: "Disposal #" },
        { key: "disposal_date", label: "Date" },
        { key: "disposal_type", label: "Type" },
        { key: "bmw_category", label: "BMW Category" },
        { key: "write_off_value", label: "Write-off", align: "right" },
        { key: "certificate_number", label: "Certificate #" },
        { key: "status", label: "Status" },
        { key: "disposed_by", label: "Disposed By" },
        { key: "approved_by", label: "Approved By" },
        { key: "branch_name", label: "Branch" },
      ];
      case "abc-analysis": return [
        { key: "abc_class", label: "Class" },
        { key: "item_code", label: "Code" },
        { key: "item_name", label: "Item" },
        { key: "category_name", label: "Category" },
        { key: "consumption_qty", label: "Consumption Qty", align: "right" },
        { key: "consumption_value", label: "Consumption Value", align: "right" },
        { key: "cumulative_pct", label: "Cumulative %", align: "right" },
        { key: "current_stock", label: "Current Stock", align: "right" },
        { key: "stock_value", label: "Stock Value", align: "right" },
      ];
      case "vendor-performance": return [
        { key: "vendor_name", label: "Vendor" },
        { key: "contact_person", label: "Contact" },
        { key: "total_pos", label: "POs", align: "right" },
        { key: "total_grns", label: "GRNs", align: "right" },
        { key: "total_po_value", label: "PO Value", align: "right" },
        { key: "total_grn_value", label: "GRN Value", align: "right" },
        { key: "avg_delivery_days", label: "Avg Delivery Days", align: "right" },
        { key: "qc_passes", label: "QC Pass", align: "right" },
        { key: "qc_failures", label: "QC Fail", align: "right" },
        { key: "quality_score", label: "Quality %", align: "right" },
        { key: "performance_score", label: "Score", align: "right" },
      ];
      case "purchase-register": return [
        { key: "invoice_date", label: "Invoice Date" },
        { key: "invoice_number", label: "Invoice #" },
        { key: "grn_number", label: "GRN #" },
        { key: "vendor_name", label: "Vendor" },
        { key: "vendor_gstin", label: "GSTIN" },
        { key: "place_of_supply", label: "Place of Supply" },
        { key: "supply_type", label: "Supply Type" },
        { key: "hsn_codes", label: "HSN Codes" },
        { key: "taxable_amount", label: "Taxable", align: "right" },
        { key: "cgst_amount", label: "CGST", align: "right" },
        { key: "sgst_amount", label: "SGST", align: "right" },
        { key: "igst_amount", label: "IGST", align: "right" },
        { key: "total_gst", label: "Total GST", align: "right" },
        { key: "invoice_amount", label: "Invoice Value", align: "right" },
        { key: "itc_status", label: "ITC Status" },
        { key: "gstr2a_matched", label: "GSTR-2A", render: (v: any) => v ? "Matched" : "Unmatched" },
      ];
      case "purchase-register-hsn": return [
        { key: "hsn_code", label: "HSN/SAC" },
        { key: "item_description", label: "Description" },
        { key: "gst_rate", label: "GST Rate %", align: "right" },
        { key: "uqc", label: "UQC" },
        { key: "total_qty", label: "Qty", align: "right" },
        { key: "taxable_value", label: "Taxable Value", align: "right" },
        { key: "cgst_amount", label: "CGST", align: "right" },
        { key: "sgst_amount", label: "SGST", align: "right" },
        { key: "igst_amount", label: "IGST", align: "right" },
        { key: "total_gst", label: "Total GST", align: "right" },
        { key: "total_value", label: "Total Value", align: "right" },
      ];
      case "itc-tracking": return [
        { key: "invoice_date", label: "Invoice Date" },
        { key: "invoice_number", label: "Invoice #" },
        { key: "grn_number", label: "GRN #" },
        { key: "vendor_name", label: "Vendor" },
        { key: "vendor_gstin", label: "GSTIN" },
        { key: "taxable_amount", label: "Taxable", align: "right" },
        { key: "cgst_amount", label: "CGST", align: "right" },
        { key: "sgst_amount", label: "SGST", align: "right" },
        { key: "igst_amount", label: "IGST", align: "right" },
        { key: "total_gst", label: "Total GST", align: "right" },
        { key: "itc_eligible", label: "Eligible", render: (v: any) => v ? "Yes" : "No" },
        { key: "itc_claimed_amount", label: "Claimed", align: "right" },
        { key: "itc_reversal_amount", label: "Reversal", align: "right" },
        { key: "itc_status", label: "Status" },
        { key: "gstr2a_matched", label: "GSTR-2A", render: (v: any) => v ? "Matched" : "Unmatched" },
        { key: "financial_year", label: "FY" },
        { key: "return_period", label: "Period" },
      ];
      case "itc-summary": return [
        { key: "financial_year", label: "Financial Year" },
        { key: "return_period", label: "Return Period" },
        { key: "total_invoices", label: "Invoices", align: "right" },
        { key: "taxable_amount", label: "Taxable", align: "right" },
        { key: "cgst_amount", label: "CGST", align: "right" },
        { key: "sgst_amount", label: "SGST", align: "right" },
        { key: "igst_amount", label: "IGST", align: "right" },
        { key: "total_gst", label: "Total GST", align: "right" },
        { key: "itc_claimed", label: "ITC Claimed", align: "right" },
        { key: "itc_reversal", label: "ITC Reversal", align: "right" },
        { key: "itc_pending", label: "ITC Pending", align: "right" },
        { key: "matched_count", label: "Matched", align: "right" },
        { key: "unmatched_count", label: "Unmatched", align: "right" },
      ];
      case "gst-rate-summary": return [
        { key: "gst_rate", label: "GST Rate %", align: "right" },
        { key: "invoice_count", label: "Invoices", align: "right" },
        { key: "total_qty", label: "Total Qty", align: "right" },
        { key: "taxable_value", label: "Taxable Value", align: "right" },
        { key: "cgst", label: "CGST", align: "right" },
        { key: "sgst", label: "SGST", align: "right" },
        { key: "igst", label: "IGST", align: "right" },
        { key: "total_tax", label: "Total Tax", align: "right" },
      ];
      case "hsn-item-map": return [
        { key: "item_code", label: "Item Code" },
        { key: "name", label: "Item Name" },
        { key: "hsn_code", label: "HSN/SAC" },
        { key: "gst_rate", label: "GST Rate %", align: "right" },
        { key: "item_type", label: "Type" },
        { key: "unit_of_measure", label: "UOM" },
        { key: "category_name", label: "Category" },
        { key: "hsn_mapped", label: "HSN Mapped", render: (v: any) => v ? "Yes" : "No" },
      ];
      default: return [];
    }
  })();

  const handleExcelExport = async () => { if (rows.length > 0 && rptMeta) await exportToExcel(currentColumns, rows, rptMeta.label); };
  const handlePDFExport = () => { if (rows.length > 0 && rptMeta) exportToPDF(currentColumns, rows, rptMeta.label, summary); };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <button onClick={() => { setActiveReport(null); setReportData(null); }} className="p-1.5 rounded hover:bg-muted"><ArrowLeft className="h-4 w-4" /></button>
        <div>
          <h2 className="text-base font-semibold">{rptMeta?.label}</h2>
          <p className="text-xs text-muted-foreground">{rptMeta?.desc}</p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          {rows.length > 0 && (
            <>
              <span className="text-xs text-muted-foreground bg-muted px-2 py-1 rounded">{rows.length} records</span>
              <Button variant="outline" size="sm" className="h-8 gap-1.5" onClick={handleExcelExport}>
                <FileSpreadsheet className="h-3.5 w-3.5" />
                <span className="text-xs">Excel</span>
              </Button>
              <Button variant="outline" size="sm" className="h-8 gap-1.5" onClick={handlePDFExport}>
                <FileText className="h-3.5 w-3.5" />
                <span className="text-xs">PDF</span>
              </Button>
            </>
          )}
        </div>
      </div>

      {/* ── Filters per report type ── */}
      {activeReport === "stock-ledger" && (
        <ReportFilterBar onRun={() => runReport()} loading={loading}>
          <FilterField label="From Date"><Input type="date" className="h-9 w-40" value={filters.fromDate || ""} onChange={e => setFilter("fromDate", e.target.value)} /></FilterField>
          <FilterField label="To Date"><Input type="date" className="h-9 w-40" value={filters.toDate || ""} onChange={e => setFilter("toDate", e.target.value)} /></FilterField>
          <FilterField label="Branch">
            <Select value={filters.branchId || "all"} onValueChange={v => setFilter("branchId", v)}><SelectTrigger className="h-9 w-44"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All Branches</SelectItem>{branches.map((b: any) => <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>)}</SelectContent>
            </Select>
          </FilterField>
        </ReportFilterBar>
      )}

      {activeReport === "stock-statement" && (
        <ReportFilterBar onRun={() => runReport()} loading={loading}>
          <FilterField label="Branch">
            <Select value={filters.branchId || "all"} onValueChange={v => setFilter("branchId", v)}><SelectTrigger className="h-9 w-44"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All Branches</SelectItem>{branches.map((b: any) => <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>)}</SelectContent>
            </Select>
          </FilterField>
          <FilterField label="Category">
            <Select value={filters.categoryId || "all"} onValueChange={v => setFilter("categoryId", v)}><SelectTrigger className="h-9 w-44"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All Categories</SelectItem>{categories.map((c: any) => <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>)}</SelectContent>
            </Select>
          </FilterField>
          <FilterField label="Item Type">
            <Select value={filters.itemType || "all"} onValueChange={v => setFilter("itemType", v)}><SelectTrigger className="h-9 w-36"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All Types</SelectItem><SelectItem value="medicine">Medicine</SelectItem><SelectItem value="surgical">Surgical</SelectItem><SelectItem value="consumable">Consumable</SelectItem><SelectItem value="equipment">Equipment</SelectItem><SelectItem value="general">General</SelectItem></SelectContent>
            </Select>
          </FilterField>
        </ReportFilterBar>
      )}

      {activeReport === "expiry" && (
        <ReportFilterBar onRun={() => runReport()} loading={loading}>
          <FilterField label="Status">
            <Select value={filters.status || "all"} onValueChange={v => setFilter("status", v)}><SelectTrigger className="h-9 w-40"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All</SelectItem><SelectItem value="expired">Expired</SelectItem><SelectItem value="30days">Within 30 Days</SelectItem><SelectItem value="60days">Within 60 Days</SelectItem><SelectItem value="90days">Within 90 Days</SelectItem></SelectContent>
            </Select>
          </FilterField>
          <FilterField label="Branch">
            <Select value={filters.branchId || "all"} onValueChange={v => setFilter("branchId", v)}><SelectTrigger className="h-9 w-44"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All Branches</SelectItem>{branches.map((b: any) => <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>)}</SelectContent>
            </Select>
          </FilterField>
          <FilterField label="From Date"><Input type="date" className="h-9 w-40" value={filters.fromDate || ""} onChange={e => setFilter("fromDate", e.target.value)} /></FilterField>
          <FilterField label="To Date"><Input type="date" className="h-9 w-40" value={filters.toDate || ""} onChange={e => setFilter("toDate", e.target.value)} /></FilterField>
        </ReportFilterBar>
      )}

      {activeReport === "indent-status" && (
        <ReportFilterBar onRun={() => runReport()} loading={loading}>
          <FilterField label="From Date"><Input type="date" className="h-9 w-40" value={filters.fromDate || ""} onChange={e => setFilter("fromDate", e.target.value)} /></FilterField>
          <FilterField label="To Date"><Input type="date" className="h-9 w-40" value={filters.toDate || ""} onChange={e => setFilter("toDate", e.target.value)} /></FilterField>
          <FilterField label="Status">
            <Select value={filters.status || "all"} onValueChange={v => setFilter("status", v)}><SelectTrigger className="h-9 w-36"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All</SelectItem><SelectItem value="draft">Draft</SelectItem><SelectItem value="submitted">Submitted</SelectItem><SelectItem value="approved">Approved</SelectItem><SelectItem value="rejected">Rejected</SelectItem><SelectItem value="converted_to_po">Converted</SelectItem></SelectContent>
            </Select>
          </FilterField>
          <FilterField label="Priority">
            <Select value={filters.priority || "all"} onValueChange={v => setFilter("priority", v)}><SelectTrigger className="h-9 w-32"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All</SelectItem><SelectItem value="normal">Normal</SelectItem><SelectItem value="high">High</SelectItem><SelectItem value="urgent">Urgent</SelectItem><SelectItem value="critical">Critical</SelectItem></SelectContent>
            </Select>
          </FilterField>
          <FilterField label="Branch">
            <Select value={filters.branchId || "all"} onValueChange={v => setFilter("branchId", v)}><SelectTrigger className="h-9 w-44"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All Branches</SelectItem>{branches.map((b: any) => <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>)}</SelectContent>
            </Select>
          </FilterField>
        </ReportFilterBar>
      )}

      {activeReport === "po-status" && (
        <ReportFilterBar onRun={() => runReport()} loading={loading}>
          <FilterField label="From Date"><Input type="date" className="h-9 w-40" value={filters.fromDate || ""} onChange={e => setFilter("fromDate", e.target.value)} /></FilterField>
          <FilterField label="To Date"><Input type="date" className="h-9 w-40" value={filters.toDate || ""} onChange={e => setFilter("toDate", e.target.value)} /></FilterField>
          <FilterField label="Status">
            <Select value={filters.status || "all"} onValueChange={v => setFilter("status", v)}><SelectTrigger className="h-9 w-36"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All</SelectItem><SelectItem value="draft">Draft</SelectItem><SelectItem value="approved">Approved</SelectItem><SelectItem value="partial">Partial</SelectItem><SelectItem value="complete">Complete</SelectItem><SelectItem value="cancelled">Cancelled</SelectItem></SelectContent>
            </Select>
          </FilterField>
          <FilterField label="Vendor">
            <Select value={filters.vendorId || "all"} onValueChange={v => setFilter("vendorId", v)}><SelectTrigger className="h-9 w-48"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All Vendors</SelectItem>{vendors.map((v: any) => <SelectItem key={v.id} value={String(v.id)}>{v.name}</SelectItem>)}</SelectContent>
            </Select>
          </FilterField>
        </ReportFilterBar>
      )}

      {activeReport === "grn" && (
        <ReportFilterBar onRun={() => runReport()} loading={loading}>
          <FilterField label="From Date"><Input type="date" className="h-9 w-40" value={filters.fromDate || ""} onChange={e => setFilter("fromDate", e.target.value)} /></FilterField>
          <FilterField label="To Date"><Input type="date" className="h-9 w-40" value={filters.toDate || ""} onChange={e => setFilter("toDate", e.target.value)} /></FilterField>
          <FilterField label="Vendor">
            <Select value={filters.vendorId || "all"} onValueChange={v => setFilter("vendorId", v)}><SelectTrigger className="h-9 w-48"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All Vendors</SelectItem>{vendors.map((v: any) => <SelectItem key={v.id} value={String(v.id)}>{v.name}</SelectItem>)}</SelectContent>
            </Select>
          </FilterField>
          <FilterField label="Branch">
            <Select value={filters.branchId || "all"} onValueChange={v => setFilter("branchId", v)}><SelectTrigger className="h-9 w-44"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All Branches</SelectItem>{branches.map((b: any) => <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>)}</SelectContent>
            </Select>
          </FilterField>
        </ReportFilterBar>
      )}

      {activeReport === "issue" && (
        <ReportFilterBar onRun={() => runReport()} loading={loading}>
          <FilterField label="From Date"><Input type="date" className="h-9 w-40" value={filters.fromDate || ""} onChange={e => setFilter("fromDate", e.target.value)} /></FilterField>
          <FilterField label="To Date"><Input type="date" className="h-9 w-40" value={filters.toDate || ""} onChange={e => setFilter("toDate", e.target.value)} /></FilterField>
          <FilterField label="Department">
            <Select value={filters.departmentId || "all"} onValueChange={v => setFilter("departmentId", v)}><SelectTrigger className="h-9 w-48"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All Departments</SelectItem>{departments.map((d: any) => <SelectItem key={d.id} value={String(d.id)}>{d.name}</SelectItem>)}</SelectContent>
            </Select>
          </FilterField>
          <FilterField label="Type">
            <Select value={filters.issueType || "all"} onValueChange={v => setFilter("issueType", v)}><SelectTrigger className="h-9 w-36"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All</SelectItem><SelectItem value="department">Department</SelectItem><SelectItem value="patient">Patient</SelectItem></SelectContent>
            </Select>
          </FilterField>
        </ReportFilterBar>
      )}

      {activeReport === "slow-moving" && (
        <ReportFilterBar onRun={() => runReport()} loading={loading}>
          <FilterField label="No Movement Days">
            <Select value={filters.days || "90"} onValueChange={v => setFilter("days", v)}><SelectTrigger className="h-9 w-36"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="30">30 Days</SelectItem><SelectItem value="60">60 Days</SelectItem><SelectItem value="90">90 Days</SelectItem><SelectItem value="180">180 Days</SelectItem><SelectItem value="365">1 Year</SelectItem></SelectContent>
            </Select>
          </FilterField>
          <FilterField label="Branch">
            <Select value={filters.branchId || "all"} onValueChange={v => setFilter("branchId", v)}><SelectTrigger className="h-9 w-44"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All Branches</SelectItem>{branches.map((b: any) => <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>)}</SelectContent>
            </Select>
          </FilterField>
        </ReportFilterBar>
      )}

      {activeReport === "transfer" && (
        <ReportFilterBar onRun={() => runReport()} loading={loading}>
          <FilterField label="From Date"><Input type="date" className="h-9 w-40" value={filters.fromDate || ""} onChange={e => setFilter("fromDate", e.target.value)} /></FilterField>
          <FilterField label="To Date"><Input type="date" className="h-9 w-40" value={filters.toDate || ""} onChange={e => setFilter("toDate", e.target.value)} /></FilterField>
          <FilterField label="Status">
            <Select value={filters.status || "all"} onValueChange={v => setFilter("status", v)}><SelectTrigger className="h-9 w-36"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All</SelectItem><SelectItem value="requested">Requested</SelectItem><SelectItem value="approved">Approved</SelectItem><SelectItem value="dispatched">Dispatched</SelectItem><SelectItem value="received">Received</SelectItem><SelectItem value="rejected">Rejected</SelectItem></SelectContent>
            </Select>
          </FilterField>
        </ReportFilterBar>
      )}

      {activeReport === "disposal" && (
        <ReportFilterBar onRun={() => runReport()} loading={loading}>
          <FilterField label="From Date"><Input type="date" className="h-9 w-40" value={filters.fromDate || ""} onChange={e => setFilter("fromDate", e.target.value)} /></FilterField>
          <FilterField label="To Date"><Input type="date" className="h-9 w-40" value={filters.toDate || ""} onChange={e => setFilter("toDate", e.target.value)} /></FilterField>
          <FilterField label="Type">
            <Select value={filters.disposalType || "all"} onValueChange={v => setFilter("disposalType", v)}><SelectTrigger className="h-9 w-36"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All</SelectItem><SelectItem value="expired">Expired</SelectItem><SelectItem value="damaged">Damaged</SelectItem><SelectItem value="recalled">Recalled</SelectItem><SelectItem value="condemned">Condemned</SelectItem></SelectContent>
            </Select>
          </FilterField>
          <FilterField label="Status">
            <Select value={filters.status || "all"} onValueChange={v => setFilter("status", v)}><SelectTrigger className="h-9 w-36"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All</SelectItem><SelectItem value="draft">Draft</SelectItem><SelectItem value="approved">Approved</SelectItem><SelectItem value="rejected">Rejected</SelectItem></SelectContent>
            </Select>
          </FilterField>
        </ReportFilterBar>
      )}

      {activeReport === "abc-analysis" && (
        <ReportFilterBar onRun={() => runReport()} loading={loading}>
          <FilterField label="Period (months)">
            <Select value={filters.period || "12"} onValueChange={v => setFilter("period", v)}><SelectTrigger className="h-9 w-36"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="3">3 Months</SelectItem><SelectItem value="6">6 Months</SelectItem><SelectItem value="12">12 Months</SelectItem><SelectItem value="24">24 Months</SelectItem></SelectContent>
            </Select>
          </FilterField>
          <FilterField label="Branch">
            <Select value={filters.branchId || "all"} onValueChange={v => setFilter("branchId", v)}><SelectTrigger className="h-9 w-44"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All Branches</SelectItem>{branches.map((b: any) => <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>)}</SelectContent>
            </Select>
          </FilterField>
        </ReportFilterBar>
      )}

      {activeReport === "vendor-performance" && (
        <ReportFilterBar onRun={() => runReport()} loading={loading}>
          <FilterField label="From Date"><Input type="date" className="h-9 w-40" value={filters.fromDate || ""} onChange={e => setFilter("fromDate", e.target.value)} /></FilterField>
          <FilterField label="To Date"><Input type="date" className="h-9 w-40" value={filters.toDate || ""} onChange={e => setFilter("toDate", e.target.value)} /></FilterField>
          <FilterField label="Vendor">
            <Select value={filters.vendorId || "all"} onValueChange={v => setFilter("vendorId", v)}><SelectTrigger className="h-9 w-48"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All Vendors</SelectItem>{vendors.map((v: any) => <SelectItem key={v.id} value={String(v.id)}>{v.name}</SelectItem>)}</SelectContent>
            </Select>
          </FilterField>
        </ReportFilterBar>
      )}

      {/* ── GST Report Filters ── */}
      {activeReport === "purchase-register" && (
        <ReportFilterBar onRun={() => runReport()} loading={loading}>
          <FilterField label="From Date"><Input type="date" className="h-9 w-40" value={filters.fromDate || ""} onChange={e => setFilter("fromDate", e.target.value)} /></FilterField>
          <FilterField label="To Date"><Input type="date" className="h-9 w-40" value={filters.toDate || ""} onChange={e => setFilter("toDate", e.target.value)} /></FilterField>
          <FilterField label="Vendor">
            <Select value={filters.vendorId || "all"} onValueChange={v => setFilter("vendorId", v)}><SelectTrigger className="h-9 w-48"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All Vendors</SelectItem>{vendors.map((v: any) => <SelectItem key={v.id} value={String(v.id)}>{v.name}</SelectItem>)}</SelectContent>
            </Select>
          </FilterField>
          <FilterField label="Branch">
            <Select value={filters.branchId || "all"} onValueChange={v => setFilter("branchId", v)}><SelectTrigger className="h-9 w-44"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All Branches</SelectItem>{branches.map((b: any) => <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>)}</SelectContent>
            </Select>
          </FilterField>
          <FilterField label="Supply Type">
            <Select value={filters.supplyType || "all"} onValueChange={v => setFilter("supplyType", v)}><SelectTrigger className="h-9 w-40"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All</SelectItem><SelectItem value="intra_state">Intra-State (CGST+SGST)</SelectItem><SelectItem value="inter_state">Inter-State (IGST)</SelectItem></SelectContent>
            </Select>
          </FilterField>
        </ReportFilterBar>
      )}
      {(activeReport === "purchase-register-hsn" || activeReport === "gst-rate-summary") && (
        <ReportFilterBar onRun={() => runReport()} loading={loading}>
          <FilterField label="From Date"><Input type="date" className="h-9 w-40" value={filters.fromDate || ""} onChange={e => setFilter("fromDate", e.target.value)} /></FilterField>
          <FilterField label="To Date"><Input type="date" className="h-9 w-40" value={filters.toDate || ""} onChange={e => setFilter("toDate", e.target.value)} /></FilterField>
          <FilterField label="Branch">
            <Select value={filters.branchId || "all"} onValueChange={v => setFilter("branchId", v)}><SelectTrigger className="h-9 w-44"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All Branches</SelectItem>{branches.map((b: any) => <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>)}</SelectContent>
            </Select>
          </FilterField>
        </ReportFilterBar>
      )}
      {activeReport === "itc-tracking" && (
        <ReportFilterBar onRun={() => runReport()} loading={loading}>
          <FilterField label="From Date"><Input type="date" className="h-9 w-40" value={filters.fromDate || ""} onChange={e => setFilter("fromDate", e.target.value)} /></FilterField>
          <FilterField label="To Date"><Input type="date" className="h-9 w-40" value={filters.toDate || ""} onChange={e => setFilter("toDate", e.target.value)} /></FilterField>
          <FilterField label="Vendor">
            <Select value={filters.vendorId || "all"} onValueChange={v => setFilter("vendorId", v)}><SelectTrigger className="h-9 w-48"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All Vendors</SelectItem>{vendors.map((v: any) => <SelectItem key={v.id} value={String(v.id)}>{v.name}</SelectItem>)}</SelectContent>
            </Select>
          </FilterField>
          <FilterField label="ITC Status">
            <Select value={filters.status || "all"} onValueChange={v => setFilter("status", v)}><SelectTrigger className="h-9 w-40"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All Statuses</SelectItem><SelectItem value="pending">Pending</SelectItem><SelectItem value="eligible">Eligible</SelectItem><SelectItem value="claimed">Claimed</SelectItem><SelectItem value="reversed">Reversed</SelectItem><SelectItem value="ineligible">Ineligible</SelectItem></SelectContent>
            </Select>
          </FilterField>
          <FilterField label="Financial Year">
            <Select value={filters.financialYear || "all"} onValueChange={v => setFilter("financialYear", v)}><SelectTrigger className="h-9 w-40"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All Years</SelectItem><SelectItem value="2025-2026">2025-2026</SelectItem><SelectItem value="2024-2025">2024-2025</SelectItem><SelectItem value="2023-2024">2023-2024</SelectItem></SelectContent>
            </Select>
          </FilterField>
        </ReportFilterBar>
      )}
      {activeReport === "itc-summary" && (
        <ReportFilterBar onRun={() => runReport()} loading={loading}>
          <FilterField label="Financial Year">
            <Select value={filters.financialYear || "all"} onValueChange={v => setFilter("financialYear", v)}><SelectTrigger className="h-9 w-40"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All Years</SelectItem><SelectItem value="2025-2026">2025-2026</SelectItem><SelectItem value="2024-2025">2024-2025</SelectItem><SelectItem value="2023-2024">2023-2024</SelectItem></SelectContent>
            </Select>
          </FilterField>
        </ReportFilterBar>
      )}
      {activeReport === "hsn-item-map" && (
        <ReportFilterBar onRun={() => runReport()} loading={loading} />
      )}

      {/* ── Summary Cards ── */}
      {summary && activeReport === "stock-statement" && (
        <div className="grid grid-cols-3 gap-3">
          <SummaryCard label="Total Items" value={summary.totalItems} />
          <SummaryCard label="Total Quantity" value={summary.totalQty?.toLocaleString()} />
          <SummaryCard label="Total Value" value={`Rs ${fmtCurrency(summary.totalValue)}`} color="text-blue-700" />
        </div>
      )}
      {summary && activeReport === "expiry" && (
        <div className="grid grid-cols-4 gap-3">
          <SummaryCard label="Expired" value={summary.expired} color="text-red-700" />
          <SummaryCard label="Critical (30d)" value={summary.critical} color="text-red-600" />
          <SummaryCard label="Warning (60d)" value={summary.warning} color="text-orange-600" />
          <SummaryCard label="At-Risk Value" value={`Rs ${fmtCurrency(summary.totalAtRisk)}`} color="text-red-700" />
        </div>
      )}
      {summary && (activeReport === "indent-status" || activeReport === "po-status") && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <SummaryCard label="Total" value={summary.total} />
          {summary.totalValue && <SummaryCard label="Total Value" value={`Rs ${fmtCurrency(summary.totalValue)}`} color="text-blue-700" />}
          {Object.entries(summary.byStatus || {}).map(([k, v]) => <SummaryCard key={k} label={k.replace(/_/g, " ")} value={v as number} />)}
        </div>
      )}
      {summary && activeReport === "grn" && (
        <div className="grid grid-cols-2 gap-3">
          <SummaryCard label="Total GRNs" value={summary.total} />
          <SummaryCard label="Total Value" value={`Rs ${fmtCurrency(summary.totalValue)}`} color="text-blue-700" />
        </div>
      )}
      {summary && activeReport === "issue" && (
        <div className="grid grid-cols-2 gap-3">
          <SummaryCard label="Total Issues" value={summary.total} />
          <SummaryCard label="Total Qty Issued" value={summary.totalQtyIssued} />
        </div>
      )}
      {summary && activeReport === "slow-moving" && (
        <div className="grid grid-cols-4 gap-3">
          <SummaryCard label="Total Items" value={summary.total} />
          <SummaryCard label="Non-moving" value={summary.nonMoving} color="text-red-600" />
          <SummaryCard label="Slow-moving" value={summary.slowMoving} color="text-orange-600" />
          <SummaryCard label="Locked Value" value={`Rs ${fmtCurrency(summary.totalValue)}`} color="text-red-700" />
        </div>
      )}
      {summary && activeReport === "transfer" && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <SummaryCard label="Total Transfers" value={summary.total} />
          <SummaryCard label="Total Qty" value={summary.totalQty} />
          {Object.entries(summary.byStatus || {}).map(([k, v]) => <SummaryCard key={k} label={k} value={v as number} />)}
        </div>
      )}
      {summary && activeReport === "disposal" && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <SummaryCard label="Total Disposals" value={summary.total} />
          <SummaryCard label="Write-off Value" value={`Rs ${fmtCurrency(summary.totalWriteOff)}`} color="text-red-700" />
          {Object.entries(summary.byType || {}).map(([k, v]) => <SummaryCard key={k} label={k} value={v as number} />)}
        </div>
      )}
      {summary && activeReport === "abc-analysis" && (
        <div className="grid grid-cols-4 gap-3">
          <SummaryCard label="Total Consumption" value={`Rs ${fmtCurrency(summary.totalConsumption)}`} color="text-blue-700" />
          <SummaryCard label="Class A (80%)" value={`${summary.classA.count} items`} color="text-red-600" />
          <SummaryCard label="Class B (15%)" value={`${summary.classB.count} items`} color="text-orange-600" />
          <SummaryCard label="Class C (5%)" value={`${summary.classC.count} items`} color="text-green-600" />
        </div>
      )}

      {/* ── Report Data Tables ── */}
      {reportData && activeReport === "stock-ledger" && (
        <ReportTable columns={[
          { key: "transaction_date", label: "Date" },
          { key: "item_code", label: "Code", render: (v) => <span className="font-mono text-xs">{v}</span> },
          { key: "item_name", label: "Item" },
          { key: "transaction_type", label: "Type", render: (v) => <span className="capitalize">{v}</span> },
          { key: "batch_no", label: "Batch" },
          { key: "opening_qty", label: "Opening", align: "right" },
          { key: "quantity_in", label: "In", align: "right", render: (v) => v ? <span className="text-green-700">+{v}</span> : "-" },
          { key: "quantity_out", label: "Out", align: "right", render: (v) => v ? <span className="text-red-700">-{v}</span> : "-" },
          { key: "closing_qty", label: "Closing", align: "right", render: (v, r) => <span className="font-semibold">{v ?? r.balance_qty}</span> },
          { key: "unit_cost", label: "Rate", align: "right", render: (v) => v ? `Rs ${parseFloat(v).toFixed(2)}` : "-" },
          { key: "total_value", label: "Value", align: "right", render: (v) => v ? `Rs ${parseFloat(v).toLocaleString()}` : "-" },
          { key: "branch_name", label: "Branch" },
          { key: "remarks", label: "Remarks" },
        ]} rows={rows} />
      )}

      {reportData && activeReport === "stock-statement" && (
        <ReportTable columns={[
          { key: "item_code", label: "Code", render: (v) => <span className="font-mono text-xs">{v}</span> },
          { key: "item_name", label: "Item" },
          { key: "item_type", label: "Type", render: (v) => <span className="capitalize">{v}</span> },
          { key: "category_name", label: "Category" },
          { key: "batch_no", label: "Batch" },
          { key: "expiry_date", label: "Expiry" },
          { key: "current_qty", label: "Qty", align: "right", render: (v) => <span className="font-semibold">{v}</span> },
          { key: "unit", label: "Unit" },
          { key: "unit_cost", label: "Unit Cost", align: "right", render: (v) => `Rs ${parseFloat(v || "0").toFixed(2)}` },
          { key: "stock_value", label: "Value", align: "right", render: (v) => <span className="font-semibold">Rs {parseFloat(v || "0").toLocaleString()}</span> },
          { key: "branch_name", label: "Branch" },
        ]} rows={rows} />
      )}

      {reportData && activeReport === "expiry" && (
        <ReportTable columns={[
          { key: "item_code", label: "Code", render: (v) => <span className="font-mono text-xs">{v}</span> },
          { key: "item_name", label: "Item" },
          { key: "batch_no", label: "Batch" },
          { key: "expiry_date", label: "Expiry Date" },
          { key: "days_remaining", label: "Days Left", align: "right", render: (v) => <span className={parseInt(v) < 0 ? "text-red-700 font-bold" : parseInt(v) <= 30 ? "text-red-600" : parseInt(v) <= 60 ? "text-orange-600" : "text-amber-600"}>{v}</span> },
          { key: "risk_status", label: "Risk", render: (v) => <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${v === "Expired" ? "bg-red-100 text-red-800" : v === "Critical" ? "bg-red-50 text-red-700" : v === "Warning" ? "bg-orange-50 text-orange-700" : "bg-amber-50 text-amber-700"}`}>{v}</span> },
          { key: "current_qty", label: "Qty", align: "right" },
          { key: "at_risk_value", label: "At-Risk Value", align: "right", render: (v) => <span className="text-red-700">Rs {parseFloat(v || "0").toLocaleString()}</span> },
          { key: "branch_name", label: "Branch" },
        ]} rows={rows} />
      )}

      {reportData && activeReport === "indent-status" && (
        <ReportTable columns={[
          { key: "indent_number", label: "Indent #", render: (v) => <span className="font-mono font-medium">{v}</span> },
          { key: "request_date", label: "Date" },
          { key: "department_name", label: "Department" },
          { key: "item_count", label: "Items", align: "right" },
          { key: "priority", label: "Priority", render: (v) => <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${v === "urgent" || v === "critical" ? "bg-red-100 text-red-700" : v === "high" ? "bg-orange-100 text-orange-700" : "bg-gray-100 text-gray-700"}`}>{v || "normal"}</span> },
          { key: "status", label: "Status", render: (v) => <StatusBadge status={v} /> },
          { key: "requested_by", label: "Requested By" },
          { key: "approved_by", label: "Approved By" },
          { key: "branch_name", label: "Branch" },
        ]} rows={rows} />
      )}

      {reportData && activeReport === "po-status" && (
        <ReportTable columns={[
          { key: "po_number", label: "PO #", render: (v) => <span className="font-mono font-medium">{v}</span> },
          { key: "order_date", label: "Order Date" },
          { key: "vendor_name", label: "Vendor" },
          { key: "item_count", label: "Items", align: "right" },
          { key: "total_amount", label: "Amount", align: "right", render: (v) => `Rs ${parseFloat(v || "0").toLocaleString()}` },
          { key: "grand_total", label: "Grand Total", align: "right", render: (v) => <span className="font-semibold">Rs {parseFloat(v || "0").toLocaleString()}</span> },
          { key: "status", label: "Status", render: (v) => <StatusBadge status={v} /> },
          { key: "grn_count", label: "GRNs", align: "right" },
          { key: "expected_delivery_date", label: "Expected Delivery" },
          { key: "branch_name", label: "Branch" },
        ]} rows={rows} />
      )}

      {reportData && activeReport === "grn" && (
        <ReportTable columns={[
          { key: "grn_number", label: "GRN #", render: (v) => <span className="font-mono font-medium">{v}</span> },
          { key: "receive_date", label: "Receive Date" },
          { key: "vendor_name", label: "Vendor" },
          { key: "po_number", label: "PO #", render: (v) => v ? <span className="font-mono text-xs">{v}</span> : "-" },
          { key: "invoice_number", label: "Invoice #" },
          { key: "invoice_date", label: "Invoice Date" },
          { key: "invoice_amount", label: "Amount", align: "right", render: (v) => v ? <span className="font-semibold">Rs {parseFloat(v).toLocaleString()}</span> : "-" },
          { key: "item_count", label: "Items", align: "right" },
          { key: "qc_status", label: "QC", render: (v) => <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${v === "passed" ? "bg-green-100 text-green-700" : v === "failed" ? "bg-red-100 text-red-700" : "bg-gray-100"}`}>{v || "pending"}</span> },
          { key: "status", label: "Status", render: (v) => <StatusBadge status={v} /> },
          { key: "branch_name", label: "Branch" },
        ]} rows={rows} />
      )}

      {reportData && activeReport === "issue" && (
        <ReportTable columns={[
          { key: "issue_number", label: "Issue #", render: (v) => <span className="font-mono font-medium">{v}</span> },
          { key: "issue_date", label: "Date" },
          { key: "issue_type", label: "Type", render: (v) => <span className="capitalize">{v}</span> },
          { key: "department_name", label: "Department" },
          { key: "patient_name", label: "Patient", render: (v) => v && v.trim() ? v : "-" },
          { key: "item_count_calc", label: "Items", align: "right", render: (_v, r) => Array.isArray(r.items) ? r.items.length : 0 },
          { key: "total_qty_calc", label: "Total Qty", align: "right", render: (_v, r) => { const items = Array.isArray(r.items) ? r.items : []; return items.reduce((s: number, it: any) => s + (it.quantity || it.qty || 0), 0); } },
          { key: "issued_by", label: "Issued By" },
          { key: "status", label: "Status", render: (v) => <StatusBadge status={v} /> },
          { key: "branch_name", label: "Branch" },
        ]} rows={rows} />
      )}

      {reportData && activeReport === "slow-moving" && (
        <ReportTable columns={[
          { key: "item_code", label: "Code", render: (v) => <span className="font-mono text-xs">{v}</span> },
          { key: "item_name", label: "Item" },
          { key: "category_name", label: "Category" },
          { key: "item_type", label: "Type", render: (v) => <span className="capitalize">{v}</span> },
          { key: "current_qty", label: "Qty", align: "right" },
          { key: "unit", label: "Unit" },
          { key: "unit_cost", label: "Unit Cost", align: "right", render: (v) => `Rs ${parseFloat(v || "0").toFixed(2)}` },
          { key: "stock_value", label: "Value", align: "right", render: (v) => <span className="font-semibold text-red-700">Rs {parseFloat(v || "0").toLocaleString()}</span> },
          { key: "movement_status", label: "Status", render: (v) => <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${v === "Non-moving" ? "bg-red-100 text-red-700" : "bg-orange-100 text-orange-700"}`}>{v}</span> },
          { key: "last_movement_date", label: "Last Movement" },
          { key: "branch_name", label: "Branch" },
        ]} rows={rows} />
      )}

      {reportData && activeReport === "transfer" && (
        <ReportTable columns={[
          { key: "transfer_number", label: "Transfer #", render: (v) => <span className="font-mono font-medium">{v}</span> },
          { key: "transfer_date", label: "Date" },
          { key: "transfer_type", label: "Type", render: (v) => <span className="capitalize">{v}</span> },
          { key: "from_branch_name", label: "From Branch" },
          { key: "to_branch_name", label: "To Branch" },
          { key: "from_department", label: "From Dept" },
          { key: "to_department", label: "To Dept" },
          { key: "items", label: "Items", align: "right", render: (v) => Array.isArray(v) ? v.length : 0 },
          { key: "status", label: "Status", render: (v) => <StatusBadge status={v} /> },
          { key: "requested_by", label: "Requested By" },
        ]} rows={rows} />
      )}

      {reportData && activeReport === "disposal" && (
        <ReportTable columns={[
          { key: "disposal_number", label: "Disposal #", render: (v) => <span className="font-mono font-medium">{v}</span> },
          { key: "disposal_date", label: "Date" },
          { key: "disposal_type", label: "Type", render: (v) => <span className="capitalize">{v}</span> },
          { key: "bmw_category", label: "BMW Category", render: (v) => v ? <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${v === "yellow" ? "bg-yellow-100 text-yellow-800" : v === "red" ? "bg-red-100 text-red-700" : v === "blue" ? "bg-blue-100 text-blue-700" : v === "white" ? "bg-gray-100 text-gray-700" : "bg-purple-100 text-purple-700"}`}>{v}</span> : "-" },
          { key: "write_off_value", label: "Write-off", align: "right", render: (v) => <span className="text-red-700 font-semibold">Rs {parseFloat(v || "0").toLocaleString()}</span> },
          { key: "certificate_number", label: "Certificate #", render: (v) => v ? <span className="font-mono text-xs">{v}</span> : "-" },
          { key: "status", label: "Status", render: (v) => <StatusBadge status={v} /> },
          { key: "disposed_by", label: "Disposed By" },
          { key: "approved_by", label: "Approved By" },
          { key: "branch_name", label: "Branch" },
        ]} rows={rows} />
      )}

      {reportData && activeReport === "abc-analysis" && (
        <ReportTable columns={[
          { key: "abc_class", label: "Class", render: (v) => <span className={`px-2 py-0.5 rounded text-xs font-bold ${v === "A" ? "bg-red-100 text-red-800" : v === "B" ? "bg-orange-100 text-orange-800" : "bg-green-100 text-green-800"}`}>{v}</span> },
          { key: "item_code", label: "Code", render: (v) => <span className="font-mono text-xs">{v}</span> },
          { key: "item_name", label: "Item" },
          { key: "category_name", label: "Category" },
          { key: "consumption_qty", label: "Consumption Qty", align: "right" },
          { key: "consumption_value", label: "Consumption Value", align: "right", render: (v) => <span className="font-semibold">Rs {parseFloat(v || "0").toLocaleString()}</span> },
          { key: "cumulative_pct", label: "Cumulative %", align: "right", render: (v) => `${v}%` },
          { key: "current_stock", label: "Current Stock", align: "right" },
          { key: "stock_value", label: "Stock Value", align: "right", render: (v) => `Rs ${parseFloat(v || "0").toLocaleString()}` },
        ]} rows={rows} />
      )}

      {reportData && activeReport === "vendor-performance" && (
        <ReportTable columns={[
          { key: "vendor_name", label: "Vendor" },
          { key: "contact_person", label: "Contact" },
          { key: "total_pos", label: "POs", align: "right" },
          { key: "total_grns", label: "GRNs", align: "right" },
          { key: "total_po_value", label: "PO Value", align: "right", render: (v) => <span className="font-semibold">Rs {parseFloat(v || "0").toLocaleString()}</span> },
          { key: "total_grn_value", label: "GRN Value", align: "right", render: (v) => `Rs ${parseFloat(v || "0").toLocaleString()}` },
          { key: "avg_delivery_days", label: "Avg Delivery Days", align: "right", render: (v) => <span className={parseInt(v) > 14 ? "text-red-600" : parseInt(v) > 7 ? "text-orange-600" : "text-green-600"}>{v} days</span> },
          { key: "qc_passes", label: "QC Pass", align: "right", render: (v) => <span className="text-green-700">{v}</span> },
          { key: "qc_failures", label: "QC Fail", align: "right", render: (v) => parseInt(v) > 0 ? <span className="text-red-700">{v}</span> : <span>{v}</span> },
          { key: "quality_score", label: "Quality %", align: "right", render: (v) => <span className={parseFloat(v) >= 90 ? "text-green-700 font-semibold" : parseFloat(v) >= 70 ? "text-orange-600" : "text-red-700"}>{v}%</span> },
          { key: "performance_score", label: "Score", align: "right", render: (v) => v ? <span className="font-bold">{parseFloat(v).toFixed(1)}</span> : "-" },
        ]} rows={rows} />
      )}

      {/* ── GST Summary Cards ── */}
      {summary && activeReport === "purchase-register" && (
        <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-5 gap-3">
          <SummaryCard label="Total Invoices" value={summary.totalInvoices} />
          <SummaryCard label="Taxable Value" value={`Rs ${fmtCurrency(summary.totalTaxable)}`} />
          <SummaryCard label="CGST" value={`Rs ${fmtCurrency(summary.totalCgst)}`} color="text-blue-700" />
          <SummaryCard label="SGST" value={`Rs ${fmtCurrency(summary.totalSgst)}`} color="text-blue-700" />
          <SummaryCard label="IGST" value={`Rs ${fmtCurrency(summary.totalIgst)}`} color="text-violet-700" />
          <SummaryCard label="Total GST" value={`Rs ${fmtCurrency(summary.totalGst)}`} color="text-green-700" />
          <SummaryCard label="Invoice Value" value={`Rs ${fmtCurrency(summary.totalInvoiceValue)}`} color="text-blue-800" />
          <SummaryCard label="GSTR-2A Matched" value={summary.gstr2aMatched} color="text-green-700" />
          <SummaryCard label="GSTR-2A Unmatched" value={summary.gstr2aUnmatched} color="text-orange-600" />
        </div>
      )}
      {summary && activeReport === "itc-tracking" && (
        <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-5 gap-3">
          <SummaryCard label="Total Records" value={summary.totalRecords} />
          <SummaryCard label="Taxable Value" value={`Rs ${fmtCurrency(summary.totalTaxable)}`} />
          <SummaryCard label="Total GST" value={`Rs ${fmtCurrency(summary.totalGst)}`} color="text-blue-700" />
          <SummaryCard label="ITC Claimed" value={`Rs ${fmtCurrency(summary.totalClaimed)}`} color="text-green-700" />
          <SummaryCard label="ITC Reversal" value={`Rs ${fmtCurrency(summary.totalReversal)}`} color="text-red-600" />
          <SummaryCard label="Eligible" value={summary.eligible} color="text-green-700" />
          <SummaryCard label="Pending" value={summary.byStatus?.pending || 0} color="text-orange-600" />
          <SummaryCard label="Claimed" value={summary.byStatus?.claimed || 0} color="text-green-700" />
          <SummaryCard label="GSTR-2A Matched" value={summary.gstr2aMatched} color="text-green-700" />
          <SummaryCard label="GSTR-2A Unmatched" value={summary.gstr2aUnmatched} color="text-orange-600" />
        </div>
      )}
      {summary && activeReport === "hsn-item-map" && (
        <div className="grid grid-cols-3 gap-3">
          <SummaryCard label="Total Items" value={summary.total} />
          <SummaryCard label="HSN Mapped" value={summary.mapped} color="text-green-700" />
          <SummaryCard label="HSN Unmapped" value={summary.unmapped} color="text-red-600" />
        </div>
      )}

      {/* ── GST Report Tables (using currentColumns) ── */}
      {reportData && ["purchase-register", "purchase-register-hsn", "itc-tracking", "itc-summary", "gst-rate-summary", "hsn-item-map"].includes(activeReport!) && (
        <ReportTable columns={currentColumns} rows={rows} />
      )}

      {reportError && <div className="text-center py-8 text-sm text-red-600 border border-red-200 rounded-lg bg-red-50/50">{reportError}</div>}
      {!reportData && !reportError && <div className="text-center py-12 text-sm text-muted-foreground border rounded-lg">Click "Generate Report" to view data</div>}
    </div>
  );
}

// ────────── Main Inventory Page ──────────
function NotificationPanel() {
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const { data: countData } = useFetch<{ unread: number }>(["inv-notif-count"], "/inventory/notifications/count");
  const { data: notifications = [] } = useFetch<any[]>(["inv-notifications"], "/inventory/notifications?limit=30");

  const markRead = async (id: number) => {
    await authFetch(`${API}/inventory/notifications/${id}/read`, { method: "PATCH" });
    qc.invalidateQueries({ queryKey: ["inv-notifications"] });
    qc.invalidateQueries({ queryKey: ["inv-notif-count"] });
  };

  const markAllRead = async () => {
    await authFetch(`${API}/inventory/notifications/mark-all-read`, { method: "PATCH" });
    qc.invalidateQueries({ queryKey: ["inv-notifications"] });
    qc.invalidateQueries({ queryKey: ["inv-notif-count"] });
  };

  const generateAlerts = async () => {
    await authFetch(`${API}/inventory/expiry-tracking/generate-alerts`, { method: "POST" });
    qc.invalidateQueries({ queryKey: ["inv-notifications"] });
    qc.invalidateQueries({ queryKey: ["inv-notif-count"] });
  };

  const unread = countData?.unread ?? 0;

  return (
    <div className="relative">
      <button onClick={() => setOpen(!open)} className="relative p-2 rounded-md hover:bg-muted transition-colors">
        <Bell className="h-4 w-4 text-muted-foreground" />
        {unread > 0 && (
          <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 flex items-center justify-center bg-red-600 text-white text-[10px] font-bold rounded-full px-1">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 top-full mt-1 w-96 bg-white border rounded-lg shadow-xl z-50 max-h-[500px] flex flex-col">
          <div className="flex items-center justify-between p-3 border-b">
            <h4 className="text-sm font-semibold">Notifications</h4>
            <div className="flex items-center gap-2">
              <button onClick={generateAlerts} className="text-[10px] text-blue-600 hover:underline">Check Expiries</button>
              {unread > 0 && <button onClick={markAllRead} className="text-[10px] text-muted-foreground hover:underline">Mark all read</button>}
              <button onClick={() => setOpen(false)}><X className="h-3.5 w-3.5 text-muted-foreground" /></button>
            </div>
          </div>
          <div className="overflow-y-auto flex-1">
            {notifications.length === 0 ? (
              <div className="p-6 text-center text-sm text-muted-foreground">No notifications yet. Click "Check Expiries" to scan for expiring items.</div>
            ) : (
              notifications.map((n: any) => (
                <div key={n.id} className={`p-3 border-b last:border-0 text-xs cursor-pointer hover:bg-muted/20 ${n.isRead ? "opacity-60" : ""}`} onClick={() => !n.isRead && markRead(n.id)}>
                  <div className="flex items-start gap-2">
                    <div className={`mt-0.5 h-2 w-2 rounded-full flex-shrink-0 ${n.severity === "critical" ? "bg-red-500" : n.severity === "warning" ? "bg-orange-500" : "bg-blue-500"}`} />
                    <div className="flex-1 min-w-0">
                      <p className={`font-medium ${n.severity === "critical" ? "text-red-800" : ""}`}>{n.title}</p>
                      <p className="text-muted-foreground mt-0.5 leading-relaxed">{n.message}</p>
                      <p className="text-muted-foreground/60 mt-1">{new Date(n.createdAt).toLocaleString()}</p>
                    </div>
                    {!n.isRead && <span className="h-1.5 w-1.5 rounded-full bg-blue-500 flex-shrink-0 mt-1" />}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default function Inventory() {
  const [activeTab, setActiveTab] = useState("dashboard");

  return (
    <div className="flex-1 space-y-4 p-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-bold tracking-tight">Inventory Management</h2>
          <p className="text-sm text-muted-foreground">Stock, Procurement & Supply Chain</p>
        </div>
        <NotificationPanel />
      </div>

      <div className="flex gap-1 overflow-x-auto border-b pb-px">
        {tabs.map(tab => (
          <button
            key={tab.value}
            onClick={() => setActiveTab(tab.value)}
            className={`flex items-center px-3 py-2 text-xs font-medium rounded-t-md whitespace-nowrap transition-colors ${
              activeTab === tab.value
                ? "bg-background border border-b-background -mb-px text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground hover:bg-muted/50"
            }`}
          >
            {tab.icon}{tab.label}
          </button>
        ))}
      </div>

      <div className="pt-2">
        {activeTab === "dashboard" && <DashboardTab />}
        {activeTab === "items" && <ItemsTab />}
        {activeTab === "vendors" && <VendorsTab />}
        {activeTab === "indents" && <IndentsTab />}
        {activeTab === "po" && <PurchaseOrdersTab />}
        {activeTab === "grn" && <GrnTab />}
        {activeTab === "stock" && <StockLedgerTab />}
        {activeTab === "transfers" && <TransfersTab />}
        {activeTab === "disposal" && <DisposalTab />}
        {activeTab === "procurement" && <ProcurementTab />}
        {activeTab === "stockcount" && <StockCountTab />}
        {activeTab === "forecasting" && <ForecastingTab />}
        {activeTab === "assets" && <AssetsTab />}
        {activeTab === "consignment" && <ConsignmentTab />}
        {activeTab === "drugregister" && <DrugRegisterTab />}
        {activeTab === "coldchain" && <ColdChainTab />}
        {activeTab === "recalls" && <RecallTab />}
        {activeTab === "qrtemplates" && <QrTemplatesTab />}
        {activeTab === "reports" && <ReportsTab />}
        {activeTab === "ai-insights" && <AiInsightsPanel onOpenSettings={() => setActiveTab("ai-settings")} />}
        {activeTab === "ai-settings" && <AiSettingsPanel />}
      </div>
    </div>
  );
}
