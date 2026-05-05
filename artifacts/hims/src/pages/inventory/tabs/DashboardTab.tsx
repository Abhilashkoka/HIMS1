

import { useAuth } from '@/contexts/AuthContext';

import { Package, Box, Truck, FileText, ClipboardList, ReceiptText, ArrowLeftRight, Trash2, AlertTriangle, TrendingDown, IndianRupee, Upload, Download } from 'lucide-react';

import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, PieChart, Pie, Cell } from 'recharts';
import { useFetch, COLORS, fmtCurrency, StatCard, StatusBadge, SectionHeader, MiniTable, ExpiryAlertsPanel, LowStockPanel, ROLE_DASH_LABELS } from '../_shared';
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


export default DashboardTab;
