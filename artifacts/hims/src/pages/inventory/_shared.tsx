import { authFetch } from "@/lib/authFetch";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";

export const API = import.meta.env.VITE_API_URL || "/api";

export const narcAuthHeaders = () => {
  const token = localStorage.getItem("hims_access_token") || "";
  return { "Content-Type": "application/json", Authorization: `Bearer ${token}` };
};

export function useFetch<T>(key: readonly unknown[], url: string) {
  return useQuery<T>({
    queryKey: key as unknown[],
    queryFn: () => authFetch(`${API}${url}`).then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }),
  });
}

export function useAuthFetch<T>(key: readonly unknown[], url: string) {
  return useQuery<T>({
    queryKey: key as unknown[],
    queryFn: () => authFetch(`${API}${url}`, { headers: { Authorization: `Bearer ${localStorage.getItem("hims_access_token") || ""}` } })
      .then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }),
  });
}

export const COLORS = ["#2563eb", "#16a34a", "#d97706", "#dc2626", "#7c3aed", "#0891b2", "#ea580c", "#4f46e5"];

export const fmtCurrency = (v: string | number) => {
  const n = typeof v === "string" ? parseFloat(v) : v;
  if (n >= 10000000) return `${(n / 10000000).toFixed(2)} Cr`;
  if (n >= 100000) return `${(n / 100000).toFixed(2)} L`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return n.toFixed(2);
};

export function StatCard({ label, value, icon, variant }: { label: string; value: string | number; icon: React.ReactNode; variant?: string }) {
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

export function StatusBadge({ status }: { status: string }) {
  const map: Record<string, string> = {
    draft: "bg-gray-100 text-gray-700", submitted: "bg-blue-100 text-blue-700",
    approved: "bg-green-100 text-green-700", rejected: "bg-red-100 text-red-700",
    complete: "bg-emerald-100 text-emerald-700", partial: "bg-amber-100 text-amber-700",
    pending: "bg-yellow-100 text-yellow-700", issued: "bg-indigo-100 text-indigo-700",
    requested: "bg-sky-100 text-sky-700", cancelled: "bg-gray-200 text-gray-600",
  };
  return <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${map[status] || "bg-gray-100 text-gray-700"}`}>{status}</span>;
}

export const ROLE_DASH_LABELS: Record<string, string> = {
  org_admin: "Organisation Overview",
  branch_admin: "Branch Administration",
  branch_manager: "Branch Manager",
  store_keeper: "Store Operations",
  auditor: "Audit & Compliance",
};

export function SectionHeader({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div className="flex items-center justify-between mb-3">
      <h3 className="text-sm font-semibold">{title}</h3>
      {subtitle && <span className="text-[10px] text-muted-foreground">{subtitle}</span>}
    </div>
  );
}

export function MiniTable({ columns, rows, emptyMsg }: { columns: { key: string; label: string; align?: string; render?: (v: any, row: any) => React.ReactNode }[]; rows: any[]; emptyMsg?: string }) {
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

export function ExpiryAlertsPanel({ alerts }: { alerts: any[] }) {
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

export function LowStockPanel({ items }: { items: any[] }) {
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

export function renderRating(r: number) {
  if (r <= 0) return <span className="text-xs text-muted-foreground">-</span>;
  const color = r >= 4.5 ? "text-green-700" : r >= 3.5 ? "text-blue-700" : r >= 2.5 ? "text-amber-600" : "text-red-600";
  return <span className={`text-xs font-medium ${color}`}>{r.toFixed(1)}/5</span>;
}

export const BMW_CATEGORIES = [
  { code: "yellow", label: "Yellow - Incineration (Human tissue, blood, body fluids)" },
  { code: "red", label: "Red - Autoclaving (Contaminated waste, tubing, catheters)" },
  { code: "white", label: "White (Translucent) - Sharps (Needles, syringes, blades)" },
  { code: "blue", label: "Blue - Recyclable (Glassware, metallic implants)" },
  { code: "cytotoxic", label: "Cytotoxic Waste (Chemotherapy drugs, Schedule I)" },
  { code: "chemical", label: "Chemical Waste (Lab reagents, disinfectants)" },
  { code: "general", label: "General / Non-hazardous (Packaging, paper, food)" },
];

export const DISPOSAL_TYPES = [
  { code: "expired", label: "Expired" },
  { code: "damaged", label: "Damaged" },
  { code: "recalled", label: "Recalled" },
  { code: "condemned", label: "Condemned" },
];

export const REPORT_LIST = [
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

export const GST_REPORT_LIST = [
  { id: "purchase-register", label: "Purchase Register", desc: "GSTR-2A reconciliation ready -- invoice-wise purchase data with GST breakup" },
  { id: "purchase-register-hsn", label: "HSN-wise Summary", desc: "HSN code grouped purchase summary for GST returns" },
  { id: "itc-tracking", label: "ITC Tracking", desc: "Input Tax Credit claiming, reversal & GSTR-2A match status" },
  { id: "itc-summary", label: "ITC Period Summary", desc: "Financial year / return period wise ITC summary" },
  { id: "gst-rate-summary", label: "GST Rate Summary", desc: "Rate-wise (0%, 5%, 12%, 18%, 28%) tax aggregation" },
  { id: "hsn-item-map", label: "HSN/SAC Mapping", desc: "Item master with HSN code and GST rate coverage" },
];

export type ReportColumn = { key: string; label: string; align?: string; render?: (v: any, row: any) => React.ReactNode };

export function getPlainValue(col: ReportColumn, row: any): string | number {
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

export async function exportToExcel(columns: ReportColumn[], rows: any[], title: string) {
  const headers = columns.map(c => c.label);
  const data = rows.map(row => columns.map(c => getPlainValue(c, row)));
  const [{ default: ExcelJS }, { saveAs }] = await Promise.all([
    import("exceljs"),
    import("file-saver"),
  ]);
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

export async function exportToPDF(columns: ReportColumn[], rows: any[], title: string, summary?: any) {
  const [{ jsPDF }, autoTableMod] = await Promise.all([
    import("jspdf"),
    import("jspdf-autotable"),
  ]);
  const autoTable = (autoTableMod as any).default || autoTableMod;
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

export function ReportFilterBar({ children, onRun, loading }: { children?: React.ReactNode; onRun: () => void; loading?: boolean }) {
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

export function ReportTable({ columns, rows, emptyMsg }: { columns: { key: string; label: string; align?: string; render?: (v: any, row: any) => React.ReactNode }[]; rows: any[]; emptyMsg?: string }) {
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

export function SummaryCard({ label, value, color }: { label: string; value: string | number; color?: string }) {
  return (
    <div className="border rounded-lg p-3 bg-white">
      <p className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider">{label}</p>
      <p className={`text-lg font-bold mt-1 ${color || ""}`}>{value}</p>
    </div>
  );
}

export function FilterField({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="flex flex-col gap-1"><Label className="text-xs font-medium">{label}</Label>{children}</div>;
}
