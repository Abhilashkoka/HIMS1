# Overview

This project is a pnpm workspace monorepo for a Hospital Information Management System (HIMS) written in TypeScript. It integrates OPD and IPD modules, digital prescriptions, lab and radiology reports, appointments, and extensive administrative settings. The system aims to streamline hospital operations, enhance patient care, and provide AI-driven clinical assistance. Key features include comprehensive patient and visit management, a full Laboratory Information System (LIS), Radiology module, IPD management, Operation Theater booking, and a robust billing system. It also incorporates government ID integration and a case management system. The project's vision is to leverage AI for diagnosis suggestions, summarization, drug interaction checks, and semantic search of patient data.

# User Preferences

I prefer detailed explanations.
I want iterative development.
Ask before making major changes.

# System Architecture

## Core Technologies
- **Monorepo**: pnpm workspaces
- **Backend**: Node.js (Express 5) for HIMS API, Python (FastAPI) for AI microservices
- **Frontend**: React 19 + Vite, wouter, TanStack React Query, Recharts, shadcn/ui, Tailwind CSS
- **Database**: PostgreSQL with Drizzle ORM and `pgvector`
- **TypeScript**: Version 5.9
- **Validation**: Zod (Node.js), Pydantic (Python)
- **API Codegen**: Orval for React Query hooks and Zod schemas

## Hybrid Architecture Components
- `artifacts/hims`: React frontend.
- `artifacts/api-server`: Express API for HIMS logic and AI proxy.
- `artifacts/ai-service`: Python FastAPI for LLM inference, RAG, and clinical AI.
- `lib/api-spec`: Centralized OpenAPI specification.
- `lib/api-client-react`: Generated client for frontend.
- `lib/db`: Drizzle ORM schema and DB management.

## AI Service Communication
The Express backend proxies AI-related requests (diagnosis, summarization, drug interaction, lab interpretation, semantic search) to the FastAPI microservice using vector embeddings.

## UI/UX and Design
The frontend employs a Swiss minimalist design with a pastel color palette (blue, green, lemon, pink) and clean sidebar navigation.

## Key Feature Specifications

### Frontend Modules
Dashboard, Patient Management, OPD & IPD, Pathology LIS, Radiology, Operation Theater, Appointments, and Settings.

### Prescription System
Digital/manual prescriptions, integrated pathology/radiology test ordering, formatted print layouts.

### Billing System
Auto-generated bills with JSONB items, payment tracking, invoice generation.

### Government ID & Case System
Integration of `aadhaarNumber` and `abhaId` with server-side validation; `cases` table for sequential numbering.

### Pathology LIS - Result Entry & QC
Age/gender-adjusted reference ranges with auto-flagging, delta checks, two-level authorization, QC Log, Critical Value Alerts. Auto-generates PDF reports.

### Lab Report Sync
Synchronizes pathology results to `lab_reports` for IPD/OPD visibility with status transitions and PDF generation.

### Human Resources Module
Comprehensive HR system including Employee Master, Attendance, Leave, Payroll, Duty Roster, Recruitment, Training, Compliance, Separation, Analytics, and Performance Appraisal.

### Inventory Management System
Dashboard, Item Master (sub-category filtering, HSN/SAC, CSV import, expiry/batch tracking, 7 item types, 15 top-level categories + 44 sub-categories), Vendors (full management with GSTIN/PAN, payment terms, item mapping, rate contracts, performance tracking), Indents/Purchase Requisitions (department-level creation, auto-suggest items, approval workflow, consolidation), Purchase Orders (manual/from indent, multi-item line items with GST, tiered approval, PDF generation, partial delivery tracking), Goods Receipt Note (manual/from PO, batch/expiry capture, auto QC checklist, rejection handling with Return Note, approval workflow), Stock Ledger & Balance (real-time per item/batch/branch, FEFO/FIFO logic, Weighted Average Cost, stock issue, stock adjustment with approval, transaction ledger), Stock Transfers (inter-branch Push/Request types, status workflow, FEFO deduction/credit), Stock Issuance (3 issue types: department/patient/counter_sale; FEFO auto-select with manual batch override; patient search by name/MRN; ISS-YYYY-NNNN numbering; issuance history list, detail view with print slip; approval workflow), Department Returns (return unused items from ward/dept to store; linked to issue notes with partial return tracking; per-item condition check: good/damaged/expired; only good items credited to stock on approval; RET-YYYY-NNNN numbering; pending->approved/rejected workflow; transactional stock credit with ledger entries), Expiry Tracking (dashboard widget with 30/60/90 day buckets + already-expired count and at-risk value; in-app notifications for store_keeper and branch_manager roles via inv_notifications table; generate-alerts endpoint creates daily alerts for expiring items; notification bell with unread count badge, mark-read/mark-all-read; short-expiry items flagged in red across all stock views with days-to-expiry countdown), Disposal (DSP-YYYY-NNNN auto-numbering; disposal types: expired/damaged/recalled/condemned; BMW Rules 2016 category mapping: yellow/red/white/blue/cytotoxic/chemical/general; branch manager approval with transactional stock deduction + ledger entries; rejection with reason; write-off value auto-calculation; CERT-YYYY-NNNN certificate generation; printable HTML certificate with BMW compliance statement + signature blocks; 3-view frontend: list/detail/create; stock search for item selection; HTML-escaped certificate output for XSS prevention).

### Inventory Standard Reports
12 standard reports with full backend endpoints (`/api/inventory/reports/<type>`) and frontend UI (report selector grid, per-report filter bars, summary metric cards, scrollable data tables with color-coded cells): Stock Ledger, Stock Statement, Expiry Report, Indent Status, PO Status, GRN Report, Issue Report, Slow/Non-moving Stock, Transfer Report, Disposal/Write-off, ABC Analysis, Vendor Performance (CTE-based aggregation). Filter options endpoint provides branches, vendors, departments, categories for all report filters. All reports exportable to Excel (xlsx with auto-sized columns) and PDF (jsPDF + autoTable with header, summary section, paginated tables, alternating row colors, MedCore HIMS footer). Dependencies: xlsx, jspdf, jspdf-autotable, file-saver.

### Indian GST Compliance
Full Indian GST compliance module with schema extensions and 6 dedicated reports:
- **Schema**: `inv_grn` extended with taxable_amount, CGST/SGST/IGST breakup, TCS, round_off, vendor_gstin, place_of_supply, supply_type (intra/inter state), e-invoice/IRN fields. `inv_grn_items` extended with hsn_code, gst_rate, per-item tax breakup. New tables: `inv_itc_tracking` (ITC lifecycle: pending->eligible->claimed/reversed/ineligible, GSTR-2A matching), `inv_po_items_hsn` (PO-level HSN/GST detail).
- **API Endpoints**: Purchase Register (`/api/inventory/reports/purchase-register`) with GSTR-2A reconciliation data; HSN-wise Summary (`/api/inventory/reports/purchase-register-hsn`); ITC Tracking CRUD (`/api/inventory/gst/itc`, PUT `/:id`); ITC Auto-generate from approved GRNs (`POST /api/inventory/gst/itc/generate`); ITC Period Summary (`/api/inventory/gst/itc-summary`); GST Rate Summary (`/api/inventory/gst/rate-summary`); HSN/SAC Item Mapping (`/api/inventory/gst/hsn-items`).
- **Frontend**: GST Compliance section in Reports tab with 6 report cards (green-themed), per-report filter bars (date range, vendor, branch, supply type, ITC status, financial year), summary metric cards (taxable/CGST/SGST/IGST/total GST, GSTR-2A match status, ITC claimed/reversal), scrollable data tables. All GST reports support Excel and PDF export.

### Integration Hooks (Cross-Module APIs)
Ready-to-connect APIs under `/api/inventory/integration/` for linking inventory with other hospital modules:
- **Patient Module** (`POST /issue-to-patient`): Issue items against patient_id with FEFO auto-pick, auto-creates billing queue entries. Returns issue number, patient info, billing items queued.
- **Billing Module** (`GET /billing-queue`, `PUT /billing-queue/mark-billed`): Pending billing items queue from patient issuance; mark items as billed with bill_id reference. Table: `inv_billing_queue`.
- **Finance/Accounts** (`POST /post-to-accounts`, `GET /accounts-payable`, `PUT /accounts-payable/:id/pay`, `POST /post-all-grns`): Auto-post approved GRNs to accounts payable ledger with TDS support, track payment status (pending/partial/paid). Table: `inv_accounts_payable`.
- **POS Retail** (`POST /pos-deduct`): Stock deduction for retail sales with barcode or item ID lookup, FEFO batch selection, GST calculation, payment mode tracking. Table: `inv_pos_transactions`.
- **Barcode/RFID** (`GET /barcode-lookup`, `POST /barcode-lookup-bulk`, `PUT /barcode-assign/:itemId`): Single/bulk item lookup by barcode or item_code with batch details; barcode assignment with uniqueness check. Column: `inv_items.barcode` (indexed).
- **Schema**: `inv_items.barcode` (varchar(50), indexed); `inv_billing_queue`, `inv_accounts_payable`, `inv_pos_transactions` tables.

### Barcode / QR Code Scanner (Frontend)
Camera-based barcode and QR code scanning integrated across all item-search contexts using `html5-qrcode` library:
- **Component**: `artifacts/hims/src/components/BarcodeScanner.tsx` -- reusable scanner dialog with camera access, supports 1D barcodes (Code 128, EAN, UPC) and 2D codes (QR, Data Matrix).
- **Integrated screens** (8 total): Item Master search, Indent item add, Purchase Order item add, GRN manual entry item add, Issue Note item add, Stock Balance search, Transfer item add, Disposal item add.
- **Scan behavior**: On scan, matches scanned code against item `barcode` or `itemCode` fields. If exact match found, auto-adds the item to the form. If no match, populates the search field with the scanned code for manual selection.
- **Backend**: Item listing API (`GET /inventory/items`) search also matches on `barcode` column in addition to name, itemCode, genericName.

### Physical Stock Count / Stocktaking
Full physical inventory count system in the Stock Count tab:
- **Count Types**: Full (all items), Cycle (by ABC class: A=medicine/surgical, B=consumable/implant, C=equipment/linen/general), Spot (selected items via search/barcode).
- **Schedule & Count Sheets**: Schedule a count date, auto-generates count sheets pre-populated with system quantities from `inv_stock_balance`. System qty hidden from counter during counting to avoid bias.
- **Count Entry**: Mobile-friendly scan-first design with barcode lookup, individual or batch count submission. Lock flag prevents stock movements for counted items during active count.
- **Variance Calculation**: Auto-calculates variance qty (system - counted), variance %, and variance value. Items >2% variance flagged in red.
- **Approval Workflow**: Submit for approval -> branch_manager reviews variances -> approve (auto-posts stock adjustment entries to `inv_stock_adjustments` + `inv_stock_ledger`) or reject (resets for recount).
- **Variance Dashboard**: Stats cards for total/counted/variance/high-variance items, shortage vs excess values. Filter by All/With Variance/High Variance.
- **Print Count Sheet**: PDF export for manual counting (jsPDF + autoTable).
- **Tables**: `stock_count_schedules`, `stock_count_sheets`, `stock_count_approvals`.
- **API Endpoints**: `/api/inventory/stock-counts` (list, create, detail), `/:id/start`, `/:id/cancel`, `/:id/submit`, `/:id/approve`, `/stock-count-sheets/:id` (update count), `/stock-count-sheets/batch` (batch update), `/:id/variance-summary`, `/item-history/:itemId`, `/barcode-lookup/:code`.

### Rate Contract & Tender Management
Full procurement lifecycle management in the Procurement tab:
- **Rate Contracts**: Per-item design (one row per vendor-item pair, grouped by `contract_number`). CRUD with multi-item contract creation, activate/terminate workflows. Auto-numbering: `ARC-YYYY-NNNN` (from RFQ awards) or `RC-YYYY-NNN` (manual). Tables: `inv_rate_contracts` with `title`, `created_by` columns.
- **RFQ / Tender Management**: 3-step wizard (Items, Vendors, Review). Auto-numbering `RFQ-YYYY-NNNN`. Status flow: draft -> sent -> closed -> awarded. Tables: `inv_quotations` (JSONB items/vendors), `inv_quotation_responses` (per-vendor quotes).
- **Comparative Statement (CS)**: Auto-generated from vendor responses with L1/L2/L3 ranking per item. Overall L1 vendor by total amount. Color-coded display (green=L1, yellow=L2, red=L3). Table: `inv_comparative_statements` (cs_data JSONB).
- **Award & Convert**: Award to L1 vendor, auto-convert to Rate Contract (ARC) or Purchase Order.
- **Expiry Alerts**: Contracts expiring within 30 days surfaced in alerts panel.
- **Rate Report**: Item-wise contracted rates with days remaining and status.
- **PO Rate Lookup**: When adding items to a Purchase Order, auto-fetches active contract rate for the selected vendor via `/api/inventory/rate-contracts/lookup/:itemId`. Shows green badge with contract number on PO line items.
- **API Endpoints**: `/api/inventory/rate-contracts` (grouped CRUD), `/api/inventory/quotations` (RFQ CRUD), `/api/inventory/quotation-responses/:id` (submit quotes), `/api/inventory/quotations/:id/generate-cs`, `/api/inventory/quotations/:id/award`, `/api/inventory/rate-contracts/expiry-alerts`, `/api/inventory/rate-contracts/report`.

### Authentication & Authorization Module
JWT-based authentication, 9-role RBAC, branch scoping, server-side session management.

### Administration / Master Setup Module
Dedicated `/admin` page for:
- **Organisation Profile**: Legal identity and contact details.
- **Branch Management**: CRUD for hospital branches (types, central warehouse flag, user count).
- **User Management**: Admin UI for user listing, creation, editing, password reset, role-based filtering, branch assignment.
- **Department Master**: Grid-based management with active/inactive toggling for 26 clinical and support departments.
- **Security**: Admin API routes protected with `requireAuth` + `requireRole`, Zod validation, Bearer token authentication.

### Database Schema
68+ tables covering patient data, departments, appointments, billing, pathology, radiology, OT, HR, inventory, authentication, administration, and AI embeddings.

# External Dependencies

- **AI Provider**: OpenAI (via Replit AI Integrations)
- **PDF Generation**: `pdfkit`, `bwip-js`
- **Authentication**: `bcryptjs`, `jsonwebtoken`
- **SMS Integration**: Twilio