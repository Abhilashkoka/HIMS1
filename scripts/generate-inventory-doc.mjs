import {
  Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell,
  HeadingLevel, AlignmentType, WidthType, BorderStyle, ShadingType,
  PageBreak, TabStopPosition, TabStopType, Header, Footer, PageNumber,
} from "docx";
import fs from "fs";

const BLUE = "1a56db";
const DARK = "1f2937";
const GRAY = "6b7280";
const LIGHT_BG = "f0f4ff";
const WHITE = "ffffff";
const TABLE_HEADER_BG = "1e40af";
const TABLE_ALT_BG = "f8fafc";

function heading(text, level = HeadingLevel.HEADING_1) {
  return new Paragraph({ heading: level, spacing: { before: 300, after: 150 }, children: [new TextRun({ text, bold: true, color: BLUE })] });
}

function para(text, opts = {}) {
  return new Paragraph({
    spacing: { after: 120 },
    ...opts,
    children: [new TextRun({ text, size: 22, color: DARK, ...opts.run })],
  });
}

function bulletItem(text, level = 0) {
  return new Paragraph({
    bullet: { level },
    spacing: { after: 60 },
    children: [new TextRun({ text, size: 22, color: DARK })],
  });
}

function numberedItem(text, level = 0) {
  return new Paragraph({
    numbering: { reference: "main-numbering", level },
    spacing: { after: 60 },
    children: [new TextRun({ text, size: 22, color: DARK })],
  });
}

function tableHeaderCell(text) {
  return new TableCell({
    shading: { type: ShadingType.SOLID, color: TABLE_HEADER_BG, fill: TABLE_HEADER_BG },
    children: [new Paragraph({ children: [new TextRun({ text, bold: true, color: WHITE, size: 20 })] })],
    verticalAlign: "center",
  });
}

function tableCell(text, opts = {}) {
  return new TableCell({
    shading: opts.shaded ? { type: ShadingType.SOLID, color: TABLE_ALT_BG, fill: TABLE_ALT_BG } : undefined,
    children: [new Paragraph({ children: [new TextRun({ text: text || "", size: 20, color: DARK, ...opts.run })] })],
    verticalAlign: "center",
  });
}

function featureTable(features, colWidths = [30, 70]) {
  const headerRow = new TableRow({
    tableHeader: true,
    children: [tableHeaderCell("Feature"), tableHeaderCell("Description")],
  });
  const rows = features.map((f, i) =>
    new TableRow({
      children: [
        tableCell(f.name, { shaded: i % 2 === 1, run: { bold: true } }),
        tableCell(f.desc, { shaded: i % 2 === 1 }),
      ],
    })
  );
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [headerRow, ...rows],
  });
}

function workflowSection(title, steps) {
  return [
    new Paragraph({ heading: HeadingLevel.HEADING_3, spacing: { before: 200, after: 100 }, children: [new TextRun({ text: title, bold: true, color: DARK })] }),
    ...steps.map((s, i) => numberedItem(s, 0)),
    new Paragraph({ spacing: { after: 100 }, children: [] }),
  ];
}

const today = new Date().toLocaleDateString("en-IN", { year: "numeric", month: "long", day: "numeric" });

const doc = new Document({
  numbering: {
    config: [{
      reference: "main-numbering",
      levels: [{
        level: 0, format: "decimal", text: "%1.", alignment: AlignmentType.START,
        style: { paragraph: { indent: { left: 720, hanging: 360 } } },
      }],
    }],
  },
  sections: [
    {
      properties: {},
      children: [
        new Paragraph({ spacing: { before: 3000 }, children: [] }),
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { after: 200 },
          children: [new TextRun({ text: "HIMS — Inventory Module:", size: 52, bold: true, color: BLUE })],
        }),
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { after: 100 },
          children: [new TextRun({ text: "Feature List & Workflow", size: 52, bold: true, color: BLUE })],
        }),
        new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 600 }, children: [new TextRun({ text: "─".repeat(40), color: BLUE, size: 24 })] }),
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { after: 200 },
          children: [new TextRun({ text: "Hospital Information Management System", size: 32, color: DARK })],
        }),
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { after: 100 },
          children: [new TextRun({ text: "Comprehensive Documentation", size: 28, color: GRAY })],
        }),
        new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 600 }, children: [new TextRun({ text: "─".repeat(40), color: BLUE, size: 24 })] }),
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { after: 100 },
          children: [new TextRun({ text: `Document Date: ${today}`, size: 24, color: GRAY })],
        }),
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { after: 100 },
          children: [new TextRun({ text: "Version: 1.0", size: 24, color: GRAY })],
        }),
        new Paragraph({
          alignment: AlignmentType.CENTER,
          children: [new TextRun({ text: "Confidential", size: 22, italics: true, color: GRAY })],
        }),
      ],
    },

    {
      properties: {},
      headers: {
        default: new Header({
          children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ text: "HIMS — Inventory Module", size: 18, color: GRAY, italics: true })] })],
        }),
      },
      footers: {
        default: new Footer({
          children: [new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [
              new TextRun({ text: "Page ", size: 18, color: GRAY }),
              new TextRun({ children: [PageNumber.CURRENT], size: 18, color: GRAY }),
            ],
          })],
        }),
      },
      children: [

        heading("1. Module Overview"),
        para("The HIMS Inventory Module is a comprehensive supply-chain and stock management system designed for hospitals and healthcare organisations operating across multiple branches. It covers the entire inventory lifecycle — from procurement planning (indents, quotations, purchase orders) through receiving (GRN with quality checks), stock management (ledger, balance, adjustments, counts), distribution (issue notes, transfers, department returns), and disposal of expired or damaged goods."),
        para("Key design principles include:"),
        bulletItem("Multi-branch, multi-department architecture with role-based dashboards"),
        bulletItem("Full GST/tax compliance with HSN/SAC codes, ITC tracking, GSTR-2A matching, and e-invoicing support"),
        bulletItem("Batch and expiry tracking with FIFO-based stock consumption"),
        bulletItem("Pharmacy-specific workflows: drug master, near-expiry management, DSoH risk matrix, auto-indent, cold-chain monitoring"),
        bulletItem("Controlled-substance management with narcotic register, witness-tracked destruction, and variance alerts"),
        bulletItem("Budget allocation and utilisation tracking per department per financial year"),
        bulletItem("Comprehensive reporting, forecasting, asset tracking, consignment management, and product recall workflows"),
        new Paragraph({ spacing: { after: 200 }, children: [] }),

        heading("2. Feature List"),
        para("The features are organised by functional category. Each table lists the feature name and a brief description of its capabilities within the HIMS Inventory Module."),
        new Paragraph({ spacing: { after: 150 }, children: [] }),

        // 2.1 Dashboard & Analytics
        heading("2.1 Dashboard & Analytics", HeadingLevel.HEADING_2),
        para("Role-based dashboards that surface the most relevant KPIs and action items for each user role."),
        featureTable([
          { name: "Role-Based Dashboards", desc: "Separate dashboard views for Org Admin (cross-branch overview), Branch Manager (approvals, today's activity), Store Keeper (receipts, issues, transfers), and Auditor (transaction logs, adjustment history)." },
          { name: "Summary Stat Cards", desc: "At-a-glance cards showing total stock items, stock value, low-stock count, expiry alerts, and pending GRNs." },
          { name: "Stock Value by Type Chart", desc: "Bar chart breaking down inventory value by item type (general, surgical, pharmaceutical, etc.)." },
          { name: "Items by Category Pie Chart", desc: "Pie chart showing distribution of items across categories." },
          { name: "Cross-Branch Stock Summary", desc: "Table showing item count, total quantity, and value per branch (Org Admin / Branch Admin)." },
          { name: "Vendor Performance Panel", desc: "Lists active vendors with PO count, GRN count, total PO value, and average delivery days." },
          { name: "Slow-Moving Items Panel", desc: "Identifies items with no stock movement in 60+ days, showing quantity, value, and last movement date." },
          { name: "Pending Approvals Panel", desc: "Branch Manager view showing counts of pending indents, disposals, adjustments, and returns awaiting approval." },
          { name: "Today's Activity Stats", desc: "Store Keeper view with today's receipts, issues, and transfer counts." },
          { name: "Auditor Transaction Summary", desc: "Aggregated transaction counts and values by type for compliance review." },
          { name: "Expiry Alerts Panel", desc: "Lists items nearing expiry with severity classification (expired, critical, warning, caution), batch info, and at-risk value." },
          { name: "Low Stock Panel", desc: "Items below reorder level with current quantity versus reorder threshold." },
        ]),
        new Paragraph({ spacing: { after: 200 }, children: [] }),

        // 2.2 Item Master
        heading("2.2 Item Master", HeadingLevel.HEADING_2),
        para("Central registry of all inventory items with detailed attributes for tracking and compliance."),
        featureTable([
          { name: "Item Registry", desc: "CRUD for inventory items with item code, name, generic name, manufacturer, unit of measure, and item type classification." },
          { name: "Category & Sub-Category", desc: "Hierarchical categorisation with parent-child category relationships and filtering by category." },
          { name: "HSN/SAC Code Lookup", desc: "Searchable HSN and SAC code database linked to items for GST compliance. Supports both HSN (goods) and SAC (services) codes." },
          { name: "GST Rate Configuration", desc: "Per-item GST rate assignment (default 18%) with support for different rates by item." },
          { name: "Reorder / Min / Max Levels", desc: "Configurable reorder level, minimum level, and maximum stock level per item for automated alerts." },
          { name: "Batch & Expiry Tracking Flags", desc: "Per-item toggle for batch tracking and expiry date tracking, enabling FIFO-based stock management." },
          { name: "Storage Conditions", desc: "Storage condition specification (e.g., cold chain, room temperature) per item." },
          { name: "Barcode / QR Support", desc: "Barcode field on items with built-in barcode scanner component for quick item lookup." },
          { name: "Bulk Import", desc: "Bulk item import via structured data with duplicate detection and error reporting per item." },
          { name: "Item Search & Filters", desc: "Multi-field search (name, code, generic name, barcode) with filters by category, sub-category, item type, expiry-tracked, and batch-tracked." },
        ]),
        new Paragraph({ spacing: { after: 200 }, children: [] }),

        // 2.3 Vendor Management
        heading("2.3 Vendor Management", HeadingLevel.HEADING_2),
        para("End-to-end vendor lifecycle management with performance scoring and rate contract support."),
        featureTable([
          { name: "Vendor Registry", desc: "Full vendor profile with company name, contact person, phone, email, GSTIN, PAN, address, city, state, payment terms, lead time, and vendor type." },
          { name: "Vendor–Item Mapping", desc: "Link specific items to vendors with vendor-specific item codes, preferred vendor flag, and last supply date tracking." },
          { name: "Rate Contracts", desc: "Formal rate contracts with contract number, vendor, item, contracted rate, GST rate, min/max order quantities, validity period, terms & conditions, and approval workflow." },
          { name: "Vendor Performance Scoring", desc: "Monthly performance tracking with metrics: total orders, on-time vs. late deliveries, items received/rejected, quality score, delivery score, and overall composite score." },
          { name: "Vendor Search & Filtering", desc: "Search vendors by name with active/inactive filtering." },
        ]),
        new Paragraph({ spacing: { after: 200 }, children: [] }),

        // 2.4 Procurement Cycle
        heading("2.4 Procurement Cycle", HeadingLevel.HEADING_2),
        para("Complete procurement workflow from department indent through purchase order generation."),
        featureTable([
          { name: "Indents", desc: "Department-level indents with indent number, branch, department, requester, request date, priority (normal/high/urgent), status workflow (draft → submitted → approved → rejected), and approval comments." },
          { name: "Indent Items", desc: "Line-item detail per indent showing requested quantity, approved quantity, current stock, and reorder level for informed decision-making." },
          { name: "Auto-Generated Indents", desc: "Flag for system-generated indents based on reorder level triggers (auto_generated boolean)." },
          { name: "Purchase Orders", desc: "POs linked to indents and vendors with PO number, order date, expected delivery date, status workflow (draft → approved → rejected), line items with unit rate, GST, and totals." },
          { name: "PO Line Items", desc: "Detailed PO items with quantity, unit rate, GST rate, GST amount, total amount, received quantity, and pending quantity tracking." },
          { name: "Quotations / RFQ", desc: "Request for Quotation management with quotation number, vendor, items, validity, terms, and status tracking (draft → sent → received → evaluated → awarded)." },
          { name: "Quotation Responses", desc: "Vendor responses to quotations with per-item unit price, GST rate, delivery timeline, and remarks." },
          { name: "Comparative Statements", desc: "Side-by-side comparison of quotation responses across vendors with recommended vendor selection, scoring criteria, and approval workflow." },
        ]),
        new Paragraph({ spacing: { after: 200 }, children: [] }),

        // 2.5 GRN
        heading("2.5 Goods Received Notes (GRN)", HeadingLevel.HEADING_2),
        para("Comprehensive receiving process with invoice matching, quality checks, and GST breakup."),
        featureTable([
          { name: "GRN Creation", desc: "GRN linked to PO and vendor with GRN number, received-by, receive date, invoice number/date/amount, and optional PO reference." },
          { name: "Invoice Matching", desc: "Invoice amount matching against PO totals with taxable amount, round-off, and TCS amount fields." },
          { name: "GST Breakup", desc: "Full GST decomposition: taxable amount, CGST, SGST, IGST, total GST, vendor GSTIN, place of supply, and supply type (intra/inter-state)." },
          { name: "QC Checks", desc: "Per-item quality control flags: overall condition OK, QC condition check, quantity match verification, expiry validity check, and rejection reason capture." },
          { name: "Batch & Expiry Capture", desc: "Per-line batch number and expiry date capture during receiving for full traceability." },
          { name: "E-Invoice / IRN", desc: "E-invoice number, e-invoice date, and IRN (Invoice Reference Number) fields for GST e-invoicing compliance." },
          { name: "GRN Approval Workflow", desc: "Status workflow: pending → partial → approved with approved-by and approval timestamp." },
          { name: "Return Note Reference", desc: "Link GRN to return note number for goods returned to vendor." },
        ]),
        new Paragraph({ spacing: { after: 200 }, children: [] }),

        // 2.6 Stock Operations
        heading("2.6 Stock Operations", HeadingLevel.HEADING_2),
        para("Core stock management with ledger entries, balance tracking, adjustments, and physical count."),
        featureTable([
          { name: "Stock Ledger", desc: "Transaction-level ledger recording every stock movement: item, branch, batch, expiry, transaction type, opening qty, qty in/out, closing qty, balance qty, unit cost, total value, and audit trail (created-by, timestamp)." },
          { name: "Stock Balance", desc: "Real-time stock balance per item, branch, and batch with current quantity, unit cost, and weighted average cost (WAC) value." },
          { name: "Stock Adjustments", desc: "Formal adjustment process with adjustment number, type (positive/negative), quantity, opening/closing qty, reason code, detail, adjusted-by, authorized-by, and approval workflow (pending → approved → rejected)." },
          { name: "Stock Count", desc: "Physical stock count (cycle count) capability with comparison against system balance for variance identification." },
          { name: "FIFO / Batch Tracking", desc: "Batch-level stock tracking with FIFO consumption ordering based on expiry dates." },
        ]),
        new Paragraph({ spacing: { after: 200 }, children: [] }),

        // 2.7 Stock Transfers
        heading("2.7 Stock Transfers", HeadingLevel.HEADING_2),
        para("Inter-branch and inter-department transfer management with full approval and tracking workflow."),
        featureTable([
          { name: "Transfer Request", desc: "Transfer initiation with transfer number, source/destination branch and department, transfer date, and item list with quantities and batch details." },
          { name: "Push / Pull Transfers", desc: "Support for push transfers (source initiates) and pull/request transfers (destination requests)." },
          { name: "Approval Workflow", desc: "Multi-step workflow: requested → approved → dispatched → received → rejected, with timestamps and responsible persons at each stage." },
          { name: "Dual-Side Stock Adjustment", desc: "Upon completion, stock is deducted from source and added to destination branch with corresponding stock ledger entries." },
        ]),
        new Paragraph({ spacing: { after: 200 }, children: [] }),

        // 2.8 Issue Notes
        heading("2.8 Issue Notes", HeadingLevel.HEADING_2),
        para("Stock issuance to departments and patients with override capability."),
        featureTable([
          { name: "Department Issues", desc: "Issue notes for department-level stock distribution with issue number, branch, department, issued-by, issue date, and item list." },
          { name: "Patient Issues", desc: "Direct patient-linked issues with patient ID reference and optional sale ID linkage." },
          { name: "Manual Override", desc: "Override capability for exceptional situations with mandatory override reason capture and approval requirement." },
          { name: "Issue Items", desc: "Line items with item details, quantity, batch number, expiry date, and unit cost for accurate valuation." },
        ]),
        new Paragraph({ spacing: { after: 200 }, children: [] }),

        // 2.9 Department Returns
        heading("2.9 Department Returns", HeadingLevel.HEADING_2),
        para("Returns processing against original issue notes with condition assessment."),
        featureTable([
          { name: "Return Against Issue Note", desc: "Returns linked to original issue note with return number, branch, department, return date, and returned-by tracking." },
          { name: "Condition Tracking", desc: "Per-item condition assessment during return (e.g., good, damaged, expired) to determine restockability." },
          { name: "Quantity Reconciliation", desc: "Comparison of issued quantity vs. returned quantity per item with batch/expiry reference." },
          { name: "Approval Workflow", desc: "Return approval with pending → approved status flow, approved-by, and timestamp." },
        ]),
        new Paragraph({ spacing: { after: 200 }, children: [] }),

        // 2.10 Disposal Management
        heading("2.10 Disposal Management", HeadingLevel.HEADING_2),
        para("Structured disposal of expired, damaged, or obsolete inventory with bio-medical waste categorisation."),
        featureTable([
          { name: "Disposal Notes", desc: "Disposal records with disposal number, branch, date, type (expired/damaged/obsolete), and item list with quantities and reasons." },
          { name: "BMW Categorisation", desc: "Bio-Medical Waste category assignment per disposal note and per item for regulatory compliance." },
          { name: "Write-Off Values", desc: "Financial write-off value calculation for disposed items with unit cost reference." },
          { name: "Certificate Tracking", desc: "Disposal certificate number capture for audit trail and regulatory documentation." },
          { name: "Approval Workflow", desc: "Disposal approval: pending → approved → rejected, with approver/rejector identity and reason tracking." },
        ]),
        new Paragraph({ spacing: { after: 200 }, children: [] }),

        // 2.11 Pharmacy Inventory
        heading("2.11 Pharmacy Inventory", HeadingLevel.HEADING_2),
        para("Specialised pharmacy module with drug-specific features, near-expiry management, and consumption analytics."),
        featureTable([
          { name: "Drug Master", desc: "Extended drug registry with brand name, generic name, strength, dosage form, schedule (H/H1/X), manufacturer, storage requirements, and narcotic flag." },
          { name: "Pharmacy Stock Ledger", desc: "Batch-level and summary views of pharmacy stock with search, expiry filtering, MRP, stock value, and visual stock-level indicators." },
          { name: "Near-Expiry Dashboard", desc: "Dedicated dashboard with expiry buckets (Expired, Critical 0-30d, Warning 31-60d, Watch 61-90d), at-risk value calculation, and item-level detail with rack/shelf/bin location." },
          { name: "Consumption Analytics", desc: "Drug consumption tracking with average daily consumption (ADC) calculation over configurable periods." },
          { name: "DSoH Risk Matrix", desc: "Days of Stock on Hand risk assessment: critical (< 7 days), low (7-14 days), OK (15-45 days), overstocked (> 45 days), with current stock, ADC, and DSoH per drug." },
          { name: "Auto-Indent Candidates", desc: "System identifies drugs below reorder level based on consumption patterns, calculates suggested reorder quantity, and enables one-click indent creation." },
          { name: "Cold Chain Management", desc: "Cold chain item identification, temperature-sensitive storage tracking, and dedicated cold-chain dashboard tab." },
          { name: "Pharmacy Indents", desc: "Pharmacy-specific indent creation and status management with approval workflow (draft → submitted → approved → converted_to_po)." },
        ]),
        new Paragraph({ spacing: { after: 200 }, children: [] }),

        // 2.12 Drug Register & Controlled Substances
        heading("2.12 Drug Register & Controlled Substances", HeadingLevel.HEADING_2),
        para("Narcotic and controlled substance management with regulatory compliance features."),
        featureTable([
          { name: "Narcotic Register", desc: "Dedicated register for controlled substances with transaction-level logging of every receipt, issue, and disposal." },
          { name: "Stock Reconciliation", desc: "Daily reconciliation comparing physical count against system count for controlled substances." },
          { name: "Variance Alerts", desc: "Automatic alerts when physical and system counts do not match, requiring resolution and acknowledgment." },
          { name: "Witness Tracking", desc: "Witness name and designation capture for controlled substance transactions and destructions." },
          { name: "Destruction Records", desc: "Formal destruction records with date, quantity destroyed, witness details, and certificate references." },
        ]),
        new Paragraph({ spacing: { after: 200 }, children: [] }),

        // 2.13 Budget Management
        heading("2.13 Budget Management", HeadingLevel.HEADING_2),
        para("Departmental budget allocation and utilisation tracking per financial year."),
        featureTable([
          { name: "Budget Allocations", desc: "Budget setup per department per financial year with allocated amount, allocation date, approved-by, and active status." },
          { name: "Utilisation Tracking", desc: "Real-time tracking of budget utilisation against POs with utilised amount, remaining amount, and percentage calculation." },
          { name: "PO Budget Check", desc: "Purchase orders checked against departmental budget before approval to prevent overspend." },
          { name: "Revision Requests", desc: "Budget revision workflow when allocated budget is exceeded or needs adjustment, with revision amount, reason, and approval." },
        ]),
        new Paragraph({ spacing: { after: 200 }, children: [] }),

        // 2.14 GST & Tax Compliance
        heading("2.14 GST & Tax Compliance", HeadingLevel.HEADING_2),
        para("Comprehensive GST tracking and compliance features integrated into the procurement and receiving workflow."),
        featureTable([
          { name: "ITC Tracking", desc: "Input Tax Credit tracking per GRN with taxable amount, CGST/SGST/IGST breakup, ITC eligible flag, claimed amount, reversal amount, and status (pending/claimed/reversed)." },
          { name: "GSTR-2A Matching", desc: "Matching of purchase invoices against GSTR-2A data with match date tracking and discrepancy notes." },
          { name: "HSN-Wise Tax Breakup", desc: "Tax breakup by HSN code for reporting and return filing purposes." },
          { name: "E-Invoicing (IRN)", desc: "E-invoice number and Invoice Reference Number (IRN) capture at GRN level for GST e-invoicing compliance." },
          { name: "Financial Year / Return Period", desc: "Financial year and return period assignment for ITC entries to facilitate periodic GST return filing." },
        ]),
        new Paragraph({ spacing: { after: 200 }, children: [] }),

        // 2.15 Notifications & Alerts
        heading("2.15 Notifications & Alerts", HeadingLevel.HEADING_2),
        para("Role-based notification system for proactive inventory management."),
        featureTable([
          { name: "Expiry Alerts", desc: "Automatic notifications for items approaching expiry with configurable severity levels." },
          { name: "Low-Stock Alerts", desc: "Alerts triggered when stock falls below reorder level, targeted to relevant store keepers and managers." },
          { name: "Role-Based Targeting", desc: "Notifications routed to specific users by role (org_admin, branch_manager, store_keeper) and branch for relevant action." },
          { name: "Notification Types", desc: "Support for multiple notification types: expiry_alert, low_stock, approval_required, po_status, grn_status, and custom alerts." },
          { name: "Read/Unread Tracking", desc: "Read status tracking per notification with severity levels (info, warning, critical)." },
        ]),
        new Paragraph({ spacing: { after: 200 }, children: [] }),

        // 2.16 Additional Tabs
        heading("2.16 Consignment, Assets, Forecasting & Recalls", HeadingLevel.HEADING_2),
        para("Additional operational modules extending core inventory capabilities."),
        featureTable([
          { name: "Consignment Management", desc: "Track consignment inventory held on vendor premises or received on consignment basis, separate from owned stock." },
          { name: "Asset Tracking", desc: "Capital asset register with asset details, location, maintenance schedule, and depreciation tracking." },
          { name: "Forecasting", desc: "Demand forecasting based on historical consumption data, seasonal trends, and configurable forecasting periods." },
          { name: "Product Recalls", desc: "Recall management to identify and quarantine affected batches across all branches when a manufacturer recall is issued." },
        ]),
        new Paragraph({ spacing: { after: 200 }, children: [] }),

        // 2.17 Reports
        heading("2.17 Reports", HeadingLevel.HEADING_2),
        para("Comprehensive reporting module accessible from the Reports tab."),
        featureTable([
          { name: "Stock Reports", desc: "Current stock position, stock movement summary, batch-wise stock, and branch-wise stock reports." },
          { name: "Procurement Reports", desc: "Indent summary, PO summary, GRN summary, vendor-wise purchase analysis, and pending order reports." },
          { name: "Expiry Reports", desc: "Items expiring within configurable periods, expired stock value, and disposal reports." },
          { name: "Consumption Reports", desc: "Department-wise consumption, item-wise consumption trends, and slow/fast-moving item analysis." },
          { name: "Financial Reports", desc: "Stock valuation, GST reports, ITC summary, budget utilisation, and write-off summary." },
          { name: "Export Capabilities", desc: "Export to Excel (XLSX) and PDF with auto-table formatting using jsPDF." },
        ]),
        new Paragraph({ spacing: { after: 200 }, children: [] }),

        // ─── Section 3: Feature Workflow ───
        new Paragraph({ children: [new TextRun({ break: 1 })] }),
        heading("3. Feature Workflows"),
        para("This section describes the end-to-end operational flows that connect the features listed above. Each workflow shows the sequence of actions and the modules involved."),
        new Paragraph({ spacing: { after: 150 }, children: [] }),

        ...workflowSection("3.1 Core Procurement Flow", [
          "Department identifies need and raises an Indent (with priority: normal / high / urgent).",
          "Indent is submitted for approval; Branch Manager or authorised approver reviews and approves/rejects.",
          "Approved indent triggers RFQ / Quotation creation, sent to multiple vendors.",
          "Vendor responses are collected as Quotation Responses with per-item pricing.",
          "Comparative Statement is generated, comparing vendors side-by-side; recommended vendor is selected.",
          "Purchase Order (PO) is created against selected vendor with approved quantities and rates.",
          "PO is submitted for approval; once approved, it is dispatched to the vendor.",
          "Vendor delivers goods; Store Keeper creates GRN with invoice matching and QC checks.",
          "Accepted items are posted to Stock Ledger (qty in) and Stock Balance is updated.",
          "PO received quantities and pending quantities are updated; PO status changes to complete when fully received.",
        ]),

        ...workflowSection("3.2 Stock Consumption Flow", [
          "Department raises an indent or a direct issue request for required items.",
          "Issue Note is created by the Store Keeper with item details, quantities, batch/expiry selection (FIFO).",
          "Stock is deducted from Stock Balance and a Stock Ledger entry (qty out) is recorded.",
          "Department receives the items; issue status is marked as 'issued'.",
          "If unused items need to return, department initiates a Department Return against the original Issue Note.",
          "Return items are inspected for condition (good / damaged / expired).",
          "Approved returns restore stock to Stock Balance and create a Stock Ledger entry (qty in).",
        ]),

        ...workflowSection("3.3 Disposal Flow", [
          "Near-expiry dashboard or stock review identifies expired/damaged items requiring disposal.",
          "Disposal Note is created with item list, quantities, batch details, reason, and BMW category assignment.",
          "Disposal is submitted for approval; write-off value is calculated based on unit cost × quantity.",
          "Approver reviews and approves/rejects the disposal with comments.",
          "On approval: stock is deducted from Stock Balance, Stock Ledger entry (qty out, type: disposal) is created.",
          "Disposal certificate number is recorded for audit trail and regulatory compliance.",
        ]),

        ...workflowSection("3.4 Transfer Flow", [
          "Source branch/department initiates a stock transfer (push) or destination requests a transfer (pull).",
          "Transfer request includes item list with quantities, batch details, and justification.",
          "Transfer is submitted for approval; approver reviews and approves/rejects.",
          "On approval, source branch dispatches items; dispatch-by and dispatch timestamp are recorded.",
          "Receiving branch accepts the transfer; received-by and received timestamp are recorded.",
          "Stock is deducted from source branch and added to destination branch in Stock Balance.",
          "Corresponding Stock Ledger entries are created at both branches (qty out at source, qty in at destination).",
        ]),

        ...workflowSection("3.5 Pharmacy Auto-Replenishment Flow", [
          "System continuously calculates Average Daily Consumption (ADC) and Days of Stock on Hand (DSoH) per drug.",
          "DSoH Risk Matrix classifies each drug: critical (< 7 days), low (7-14 days), OK, or overstocked.",
          "Drugs falling below reorder threshold are flagged as auto-indent candidates.",
          "System calculates suggested reorder quantity based on consumption patterns and lead time.",
          "Pharmacist reviews candidates and creates indent (manual or auto-generated).",
          "Auto-indent follows the standard procurement flow (approval → PO → GRN → stock update).",
        ]),

        ...workflowSection("3.6 Narcotic Control Flow", [
          "Every controlled substance transaction (receipt, issue, adjustment, disposal) is logged in the Narcotic Register.",
          "Daily reconciliation compares physical count against system count for each controlled substance.",
          "Any variance between physical and system count triggers a variance alert.",
          "Variance alert requires resolution with explanation and acknowledgment by authorised personnel.",
          "Destruction of controlled substances requires witness tracking (name, designation) and formal destruction record.",
          "Destruction certificates are generated and stored for regulatory audit trail.",
        ]),

        ...workflowSection("3.7 Budget Control Flow", [
          "Finance/Admin allocates budget per department per financial year with approved amount.",
          "When a Purchase Order is created, the system checks the PO value against remaining departmental budget.",
          "Budget utilisation (amount spent, remaining, percentage) is tracked in real-time.",
          "If PO would exceed remaining budget, a warning is raised and a budget revision request may be initiated.",
          "Revision requests go through approval workflow with revision amount, reason, and approver sign-off.",
          "Approved revision increases the allocated budget; utilisation percentages are recalculated.",
        ]),

        ...workflowSection("3.8 GST Compliance Flow", [
          "GRN captures full GST details: vendor GSTIN, place of supply, supply type, CGST/SGST/IGST breakup.",
          "Upon GRN approval, an ITC Tracking entry is automatically created with all tax details.",
          "ITC entry records eligibility, claimed amount, and reversal amount for accurate credit tracking.",
          "Periodic GSTR-2A matching is performed: system compares purchase invoices against GSTR-2A data.",
          "Matched invoices are marked; discrepancies are flagged with notes for follow-up.",
          "HSN-wise tax breakup reports are generated for GST return filing.",
          "Financial year and return period are assigned to each ITC entry for periodic compliance reporting.",
        ]),

        new Paragraph({ spacing: { after: 200 }, children: [] }),

        // ─── Section 4: Role-Based Access ───
        heading("4. Role-Based Access"),
        para("The following table summarises which roles interact with which feature areas. Access levels are: Full (create, read, update, approve), View (read-only), and Approve (review and approve/reject)."),
        new Paragraph({ spacing: { after: 100 }, children: [] }),

        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows: [
            new TableRow({
              tableHeader: true,
              children: [
                tableHeaderCell("Feature Area"),
                tableHeaderCell("Org Admin"),
                tableHeaderCell("Branch Manager"),
                tableHeaderCell("Store Keeper"),
                tableHeaderCell("Auditor"),
              ],
            }),
            ...([
              ["Dashboard & Analytics", "Full (all branches)", "Full (own branch)", "Full (own branch)", "View"],
              ["Item Master", "Full", "View", "View", "View"],
              ["Vendor Management", "Full", "View", "View", "View"],
              ["Indents", "Full + Approve", "Approve", "Create / View", "View"],
              ["Purchase Orders", "Full + Approve", "Approve", "Create / View", "View"],
              ["Quotations & Comparative", "Full", "Approve", "Create / View", "View"],
              ["GRN", "Full", "Approve", "Full (create, receive)", "View"],
              ["Stock Ledger & Balance", "View (all branches)", "View (own branch)", "Full", "View + Audit"],
              ["Stock Adjustments", "Approve", "Approve", "Create", "View + Audit"],
              ["Stock Transfers", "Full (cross-branch)", "Approve (own branch)", "Create / Receive", "View"],
              ["Issue Notes", "View", "View", "Full", "View"],
              ["Department Returns", "View", "Approve", "Create / Receive", "View"],
              ["Disposal Management", "Full + Approve", "Approve", "Create", "View + Audit"],
              ["Pharmacy Module", "Full", "View + Approve", "Full", "View"],
              ["Drug Register (Narcotics)", "View + Audit", "View + Approve", "Full", "View + Audit"],
              ["Budget Management", "Full", "View", "View", "View + Audit"],
              ["GST & Tax Compliance", "Full", "View", "View", "View + Audit"],
              ["Notifications", "All types", "Branch-specific", "Store-specific", "Compliance alerts"],
              ["Reports", "All reports", "Branch reports", "Operational reports", "Audit reports"],
            ]).map((row, i) =>
              new TableRow({
                children: row.map((cell, j) =>
                  j === 0
                    ? tableCell(cell, { shaded: i % 2 === 1, run: { bold: true } })
                    : tableCell(cell, { shaded: i % 2 === 1 })
                ),
              })
            ),
          ],
        }),

        new Paragraph({ spacing: { after: 300 }, children: [] }),
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { before: 200 },
          children: [new TextRun({ text: "— End of Document —", size: 22, color: GRAY, italics: true })],
        }),
      ],
    },
  ],
});

const buffer = await Packer.toBuffer(doc);
const outputPath = "HIMS_Inventory_Module_Features.docx";
fs.writeFileSync(outputPath, buffer);
console.log(`Document generated: ${outputPath} (${(buffer.length / 1024).toFixed(1)} KB)`);
