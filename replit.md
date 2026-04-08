# Overview

This project is a pnpm workspace monorepo for a Hospital Information Management System (HIMS) in TypeScript. It integrates OPD and IPD modules, digital prescriptions, lab and radiology reports, appointments, and extensive administrative settings. The system aims to streamline hospital operations, enhance patient care, and provide AI-driven clinical assistance. Key capabilities include comprehensive patient and visit management, a full Laboratory Information System (LIS), Radiology, IPD, Operation Theater booking, billing, government ID integration, and case management. The vision is to leverage AI for diagnosis suggestions, summarization, drug interaction checks, and semantic search of patient data.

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
Age/gender-adjusted reference ranges with auto-flagging, delta checks, two-level authorization, QC Log, Critical Value Alerts. Auto-generates PDF reports and synchronizes results.

### Human Resources Module
Comprehensive HR system including Employee Master, Attendance, Leave, Payroll, Duty Roster, Recruitment, Training, Compliance, Separation, Analytics, and Performance Appraisal.

### Inventory Management System
Comprehensive inventory management covering:
- **Item Master**: Detailed item tracking with sub-category filtering, HSN/SAC, expiry/batch tracking.
- **Vendors**: Full vendor management with GSTIN/PAN, payment terms, rate contracts, performance tracking.
- **Indents/Purchase Requisitions**: Department-level creation, approval workflow, consolidation.
- **Purchase Orders**: Manual/from indent, multi-item line items with GST, tiered approval, PDF generation, partial delivery tracking.
- **Goods Receipt Note (GRN)**: Manual/from PO, batch/expiry capture, auto QC checklist, rejection handling.
- **Stock Ledger & Balance**: Real-time per item/batch/branch, FEFO/FIFO, Weighted Average Cost, stock issue, adjustment.
- **Stock Transfers**: Inter-branch Push/Request types, status workflow.
- **Stock Issuance**: Three types (department/patient/counter_sale) with FEFO auto-select, approval workflow.
- **Department Returns**: Return unused items from ward/department to store with condition checking.
- **Expiry Tracking**: Dashboard widget, in-app notifications, generate-alerts endpoint for expiring items.
- **Disposal**: Auto-numbering, disposal types, BMW Rules 2016 category mapping, branch manager approval, certificate generation.

### Inventory Standard Reports
12 standard reports with full backend endpoints and frontend UI, including Stock Ledger, Expiry Report, Purchase Order Status, Issue Report, and Vendor Performance. All reports are exportable to Excel and PDF.

### Indian GST Compliance
Full Indian GST compliance module with schema extensions and 6 dedicated reports: Purchase Register, HSN-wise Summary, ITC Tracking, ITC Period Summary, GST Rate Summary, HSN/SAC Item Mapping.

### Integration Hooks (Cross-Module APIs)
Ready-to-connect APIs under `/api/inventory/integration/` for linking inventory with other hospital modules including Patient, Billing, Finance/Accounts, POS Retail, and Barcode/RFID.

### Barcode / QR Code Scanner (Frontend)
Camera-based barcode and QR code scanning integrated across all item-search contexts, using `html5-qrcode` library. Scans match against item `barcode` or `itemCode` fields.

### Physical Stock Count / Stocktaking
Full physical inventory count system supporting Full, Cycle, and Spot counts. Features include schedule & count sheets, mobile-friendly count entry, variance calculation, and approval workflow.

### Rate Contract & Tender Management
Full procurement lifecycle management including:
- **Rate Contracts**: Per-item design, CRUD, activation/termination workflows.
- **RFQ / Tender Management**: 3-step wizard, status flow from draft to awarded.
- **Comparative Statement (CS)**: Auto-generated from vendor responses with L1/L2/L3 ranking.
- **Award & Convert**: Award to L1 vendor, auto-convert to Rate Contract or Purchase Order.
- **Expiry Alerts**: Alerts for expiring contracts.

### Asset & Equipment Inventory
Assets tab in Inventory for tracking hospital equipment lifecycle:
- **Asset Register**: CRUD with auto-tag (`AST-{CAT}-YYYY-NNNNN`), QR code data, search/filter by status/category. 8 seeded demo assets (ventilator, monitors, X-ray, beds, autoclave, etc).
- **Asset Detail**: Tabbed view (Details | AMC | Maintenance | Depreciation). Shows asset info, financial data, purchase/warranty dates.
- **AMC Management**: Add/view AMC contracts per asset. Tracks coverage (comprehensive/non-comprehensive), expiry dates, renewal alerts (60-day warning banner). Status: active/expired/pending_renewal.
- **Maintenance Tracking**: Log breakdown/preventive/calibration tickets. Status flow: open -> in_progress -> resolved. Breakdown auto-sets asset to "under_repair", resolve auto-restores to "active".
- **Maintenance Board**: 3-column Kanban view (Open | In Progress | Resolved) across all assets.
- **Depreciation**: Auto-generate SLM (Straight Line) or WDV (Written Down Value) schedule across useful life years. Updates current book value.
- **Asset Transfer**: Move assets between branches/departments with audit trail.
- **Condemnation & Disposal**: Condemn -> Dispose workflow with book value write-off.
- **QR Code Print**: Generate printable QR label per asset (jsPDF).
- **Reports**: Asset register (category/branch), AMC renewal due, maintenance cost, depreciation schedule.
- **Tables**: `assets`, `asset_amc`, `asset_maintenance`, `asset_depreciation_schedule`.

### Consignment Stock Management
Consignment tab in Inventory for vendor-owned stock tracking:
- **Agreements**: CRUD with auto-number (CSA-YYYY-NNNN), vendor selection, billing cycle (on_consumption/weekly/monthly), start/end dates.
- **Agreement Items**: Add/remove items with agreed rate, GST rate, max consignment qty. Tracks current on-hand qty.
- **Consignment Receipts**: Record incoming consignment stock (like GRN but not added to owned inventory). Updates item on-hand quantities.
- **Consumption Recording**: Record item usage linked to patients. Validates available stock. Deducts from consignment qty.
- **Invoice Generation**: Auto-generate invoices for a date period. Aggregates consumption, calculates amounts and GST from agreed rates.
- **Invoice Lifecycle**: draft -> sent -> paid status workflow.
- **Stock Balance Report**: Cross-agreement view of all consignment stock on hand per vendor/item with values.
- **Dashboard Stats**: Active agreements, vendors, total consignment value, pending invoices.
- **Close Agreement**: Prevents further receipts/consumption once closed.
- **Tables**: `consignment_agreements`, `consignment_items`, `consignment_receipts`, `consignment_consumption`, `consignment_invoices`.
- **Column note**: `inv_items` uses `item_code` (not `sku`) and `unit_of_measure` (not `unit`).

### Drug License & Narcotic Register
Drug Register tab in Inventory for drug license management and controlled substance tracking:
- **Drug Licenses**: CRUD for retail/wholesale/manufacturing/pharmacy licenses with expiry tracking (90-day alert), status management (active/expired/suspended).
- **Schedule Classifications**: Assign drug schedules (OTC, G, H, H1, X, Narcotic, Psychotropic) to inventory items. Auto-sets prescription/register requirements based on schedule type.
- **Narcotic / Controlled Substance Register**: Immutable ledger for all Schedule X, narcotic, and psychotropic substance transactions (receipt/issue/return/destruction). Running balance per item+batch+branch. Negative balance guard. Witness required for issue/destruction. Prescription+doctor+patient required for issue. Correction entries only (no edits/deletes) with countersignature and correction reason.
- **Monthly Reconciliation**: Opening balance, total received, total issued, closing balance per item/batch. Balance match verification.
- **CDSCO Inspection Report**: Full transaction history for any controlled item with date range filter. Includes prescription linkage, doctor registration numbers. PDF export with official format.
- **Print Register (Form 6)**: PDF export of narcotic register in statutory format with signature blocks.
- **Dashboard**: Active licenses, expiring soon (90d), controlled items count, recent transactions, negative balance alerts. License expiry alert banner.
- **Tables**: `drug_licenses`, `schedule_classifications`, `controlled_substance_register`, `prescription_links`.
- **Business Rules**: Balance queries partitioned by item_id + batch_no + branch_id. Corrections blocked if result is negative balance.

### Cold Chain & Storage Condition Tracking
Cold Chain tab in Inventory for temperature/humidity monitoring and compliance:
- **Storage Zones**: CRUD for zones per branch (ambient, refrigerated, frozen, controlled_room_temp). Configurable min/max temp and humidity ranges. Location descriptions.
- **Zone Dashboard**: Color-coded status cards (Green=Normal, Yellow=Warning, Red=Breach) with live temperature readings and open alert counts.
- **Temperature Logs**: Manual entry (4x daily) with zone selection, auto-breach detection on submit. Filterable by zone, date range, breach-only. Shows source (manual/sensor), range, and acknowledgement status.
- **IoT Sensor Hook**: POST `/api/temperature/log` accepts sensor payloads (device_id, zone_id, temperature, humidity, timestamp) for future automation. Auto-creates breach alerts.
- **Auto-Breach Detection**: On temperature log, checks against zone thresholds. If outside range, creates cold_chain_alert, marks log as breach, sends in-app notification to store_keeper/branch_manager.
- **Breach Impact Assessment**: Dialog showing all active batches stored in breached zone with recommended action (quarantine for refrigerated/frozen, continue with documentation for ambient).
- **Item Zone Mappings**: Map items to required storage zone type at item master level. Supports special instructions. Upsert on item_id.
- **Temperature Trend Chart**: Line chart (Recharts) per zone for last 7/30 days with min/max reference lines.
- **Compliance Log**: Daily temperature record for any zone/date. Print PDF for CDSCO/NABH audit with signature blocks.
- **Alert Timeline**: Chronological breach alerts with resolve workflow (action_taken required). Shows affected items per alert.
- **Tables**: `storage_zones`, `item_storage_zone_mapping`, `temperature_logs`, `cold_chain_alerts`.

### Demand Forecasting & Auto-Indent
Forecasting tab in Inventory with 4 sub-views:
- **Forecast Dashboard**: Projected consumption for 30/60/90 days per item. Shows ADC (avg daily consumption), days of stock, stock status (critical/low/adequate/surplus), recommended purchase qty & estimated value. Sparkline trend charts per item.
- **PAR Levels**: Min/Max/Reorder level management with system auto-revision (MAC x lead time x 1.25 safety buffer). Manual override with seasonal multipliers per month. PAR review alerts when system recommendation differs by >20%.
- **Dead Stock**: Detection of items with zero movement for configurable threshold (60/90/120 days). Shows quantity and value at risk. Resolve workflow.
- **Auto-Indents**: System-generated draft indents for items below reorder level. Order qty = max_level - current_stock. Submit/approve workflow. Items grouped by branch.
- **Consumption History**: Monthly auto-compute from issuance records. Moving Average Consumption (MAC) = avg of last 3 months.
- **Tables**: `consumption_history`, `par_levels`, `auto_indents`, `dead_stock_flags`.
- **API Endpoints**: `/api/inventory/consumption-history/compute`, `/consumption-history`, `/consumption-history/mac/:itemId`, `/par-levels`, `/par-levels/:itemId` (PUT), `/par-levels/auto-revise`, `/par-levels/recommendations`, `/auto-indents/generate`, `/auto-indents` (list), `/auto-indents/:id`, `/auto-indents/:id/submit`, `/auto-indents/:id/approve`, `/dead-stock/detect`, `/dead-stock`, `/dead-stock/:id/resolve`, `/forecasting/projections`, `/forecasting/trends/:itemId`, `/forecasting/dashboard-stats`.

### Budget Control Module
Procurement budget governance system with:
- **Budget Allocation**: Editable grid (departments × budget heads) scoped by branch and financial year (April–March). Budget heads: Pharmaceuticals, Surgical Consumables, Capital Assets, Maintenance, General Stores.
- **Real-time Utilization Tracking**: PO/GRN approvals auto-deduct from department budgets. GRN-linked-to-PO tracks only cost deltas to prevent double-counting.
- **Budget Gate on Indents**: Indent approval checks budget utilization — yellow warning at >90%, blocks at >100% (requires org_admin override with role validation).
- **Mid-year Revision Workflow**: Department heads request revisions with justification. Org admins approve/reject with remarks. Approved revisions update effective budget.
- **Utilization Dashboard**: Gauge charts per department (color-coded), monthly spend trend bar chart, top 5 items by spend.
- **Reports**: Budget vs Actual, Over-budget Departments, Budget Revision History — all on-screen.
- **Navigation**: Separate sidebar entry at `/budget-control` with Wallet icon.
- **Tables**: `budget_allocations`, `budget_utilization`, `budget_revision_requests`.
- **API Routes**: `/api/budget/allocations`, `/api/budget/allocations/bulk`, `/api/budget/utilization-summary`, `/api/budget/gate-check`, `/api/budget/revision-requests`, `/api/budget/dashboard`, `/api/budget/reports/*`, `/api/budget/financial-years`, `/api/budget/heads`.

### Authentication & Authorization Module
JWT-based authentication, 9-role RBAC, branch scoping, server-side session management.

### Administration / Master Setup Module
Dedicated `/admin` page for:
- **Organisation Profile**: Legal identity and contact details.
- **Branch Management**: CRUD for hospital branches.
- **User Management**: Admin UI for user listing, creation, editing, password reset, role-based filtering, branch assignment.
- **Department Master**: Grid-based management for 26 clinical and support departments.
- **Security**: Admin API routes protected with `requireAuth` + `requireRole`, Zod validation.

### Database Schema
68+ tables covering patient data, departments, appointments, billing, pathology, radiology, OT, HR, inventory, authentication, administration, and AI embeddings.

# External Dependencies

- **AI Provider**: OpenAI (via Replit AI Integrations)
- **PDF Generation**: `pdfkit`, `bwip-js`
- **Authentication**: `bcryptjs`, `jsonwebtoken`
- **SMS Integration**: Twilio

# Development Notes

## Post-Merge Script
`scripts/post-merge.sh` runs `pnpm install --frozen-lockfile` only. Drizzle push is NOT used because many tables are created via raw SQL (not in the Drizzle schema) and Drizzle's interactive prompt hangs. All new tables must be created via raw SQL in the backend or seed scripts.

## Raw SQL Tables (not in Drizzle schema)
These tables exist in the database but are managed via raw SQL, not Drizzle schema:
`stock_count_schedules`, `stock_count_sheets`, `stock_count_approvals`, `consumption_history`, `par_levels`, `auto_indents`, `dead_stock_flags`, `assets`, `asset_amc`, `asset_maintenance`, `asset_depreciation_schedule`, `consignment_agreements`, `consignment_items`, `consignment_receipts`, `consignment_consumption`, `consignment_invoices`, `drug_licenses`, `schedule_classifications`, `controlled_substance_register`, `prescription_links`, `storage_zones`, `item_storage_zone_mapping`, `temperature_logs`, `cold_chain_alerts`, `patient_embeddings`, `inv_pos_transactions`, `inv_accounts_payable`, `inv_billing_queue`