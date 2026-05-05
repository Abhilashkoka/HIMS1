import { authFetch } from '@/lib/authFetch';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

import { FileText, ArrowLeft, FileSpreadsheet } from 'lucide-react';

import { API, useFetch, fmtCurrency, StatusBadge, REPORT_LIST, GST_REPORT_LIST, exportToExcel, exportToPDF, ReportFilterBar, ReportTable, SummaryCard, FilterField, type ReportColumn } from '../_shared';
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


export default ReportsTab;
