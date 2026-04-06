# Overview

This project is a pnpm workspace monorepo implementing a comprehensive Hospital Information Management System (HIMS) using TypeScript. It integrates OPD and IPD modules, supports digital prescriptions, manages lab and radiology reports, handles appointments, and provides extensive administrative settings. The system aims to streamline hospital operations, improve patient care, and introduce AI-driven clinical assistance. Key capabilities include patient and visit management, digital prescriptions, a full-fledged Laboratory Information System (LIS), Radiology module, IPD management, Operation Theater booking, AI-powered features for diagnosis and summarization, a robust billing system, and integration of government IDs and a case management system. The project utilizes a hybrid architecture with a Node.js Express backend for core HIMS logic and a Python FastAPI AI microservice for advanced AI functionalities. Data is persisted in PostgreSQL with Drizzle ORM and `pgvector` for vector embeddings. The frontend is built with React 19, Vite, and Tailwind CSS, following a Swiss minimalist design with a pastel color palette.

# User Preferences

I prefer detailed explanations.
I want iterative development.
Ask before making major changes.

# System Architecture

## Core Technologies
- **Monorepo**: pnpm workspaces
- **Backend**: Node.js (Express 5) for core HIMS API, Python (FastAPI) for AI microservices
- **Frontend**: React 19 + Vite, wouter for routing, TanStack React Query, Recharts, shadcn/ui, Tailwind CSS
- **Database**: PostgreSQL with Drizzle ORM and `pgvector` extension
- **TypeScript**: Version 5.9
- **Validation**: Zod (Node.js), Pydantic (Python)
- **API Codegen**: Orval for generating React Query hooks and Zod schemas from OpenAPI spec

## Hybrid Architecture Components
- `artifacts/hims`: React frontend application.
- `artifacts/api-server`: Express API server for HIMS logic and AI request proxy.
- `artifacts/ai-service`: Python FastAPI microservice for LLM inference, RAG, and clinical AI.
- `lib/api-spec`: Centralized OpenAPI specification.
- `lib/api-client-react`: Generated React Query hooks and Zod schemas.
- `lib/db`: Drizzle ORM schema and database connection management.

## AI Service Communication
The Express backend proxies AI-related requests to the FastAPI microservice for diagnosis suggestions, clinical text summarization, drug interaction checks, lab result interpretation, and semantic search of patient data via vector embeddings.

## UI/UX and Design
The frontend adopts a Swiss minimalist design with a pastel color palette (blue, green, lemon, pink) and features clean sidebar navigation.

## Key Feature Specifications

### Frontend Pages
Comprehensive modules for Dashboard, Patient Management, OPD & IPD, Pathology LIS, Radiology, Operation Theater, Appointments, and extensive Settings.

### Prescription System
Supports digital and manual prescriptions, integrates pathology and radiology test ordering, and features formatted print layouts.

### Billing System
Manages auto-generated bills with detailed JSONB items, tracks payment statuses, and generates invoices.

### Government ID & Case System
Integrates `aadhaarNumber` and `abhaId` with server-side validation and implements a `cases` table for sequential case numbering.

### Pathology LIS - Result Entry & QC
Features age/gender-adjusted reference ranges with auto-flagging, delta checks, two-level authorization for result approval, enhanced QC Log, and Critical Value Alerts. Auto-generates PDF reports.

### Lab Report Sync (Pathology -> IPD/OPD)
Synchronizes pathology results to the `lab_reports` table for IPD/OPD visibility, with status transitions and PDF generation.

### Human Resources Module
A full HR management system with sub-modules for Employee Master, Attendance & Biometrics, Leave Management, Payroll, Duty Roster, Recruitment, Training & Certifications, Compliance, Separation / Exit Management, Analytics & Reports, and Performance Appraisal.

### Inventory Management System
A comprehensive inventory management module with sub-tabs for Dashboard, Item Master, Vendors, Indents, Purchase Orders, GRN, Stock Ledger, Transfers, Disposal, and Reports.
- **Item Master**: Enhanced with sub-category hierarchical filtering, HSN/SAC code lookup (39 codes), CSV bulk import with template download, expiry/batch tracking filters, 7 item types (medicine, surgical, equipment, reagent, general, perishable, fmcg).
- **Categories**: 15 top-level categories + 44 sub-categories (hospital + retail).
- **Stock**: 65 items across pharmaceuticals, surgical, equipment, pathology consumables, and radiology consumables with 6 vendors.
- **Vendor Master**: Full vendor management with GSTIN/PAN, payment terms, lead time, vendor type, rating. Vendor detail view with 4 tabs (Overview, Item Mapping, Rate Contracts, Performance). Vendor-item mapping with preferred vendor flags and vendor item codes. Rate contract management with validity dates, min/max order qty, GST rates, and terms. Vendor performance tracking with monthly on-time delivery %, rejection rate, quality/delivery/overall scores, and trend charts. 38 vendor-item mappings, 19 rate contracts, 33 monthly performance records seeded.
- **Indents / Purchase Requisitions**: Full indent lifecycle (draft -> submitted -> approved/rejected -> converted_to_po). Features:
  - Department-level indent creation UI with branch assignment, priority (normal/urgent/critical), auto-number generation (IND-YYYY-NNNN).
  - Auto-suggest items below reorder level via `/inventory/shortage-items` endpoint; one-click add with suggested replenishment quantities.
  - Item search with instant add to indent; quantity editing in-line.
  - Auto-generate indent from all shortage items via `/inventory/indents/auto-generate`.
  - HOD/Branch Manager approval workflow: review page with per-item approved quantity editing, approval comments field.
  - Reject with mandatory reason; rejection reason displayed in detail view.
  - Status filter dropdown (all/draft/submitted/approved/rejected/converted_to_po).
  - Central store consolidation: select 2+ approved indents, consolidate items (summing quantities across branches) with estimated cost calculation for PO creation.
  - Schema: `inv_indents` has `branch_id`, `approval_comments`, `rejected_reason`, `auto_generated`; `inv_indent_items` has `current_stock`, `reorder_level`.
- **Purchase Orders (PO)**: Full PO lifecycle (draft -> approved/rejected -> delivery tracking). Features:
  - Manual PO creation with vendor selection, branch assignment, multi-item line items with per-item GST slab selection (0/5/12/18/28%), auto-calculated GST and grand total. Auto-number (PO-YYYY-NNNN).
  - Generate PO from approved indent via `/inventory/purchase-orders/from-indent/:indentId` -- pulls indent items with approved quantities and item costs, applies default GST rate, auto-marks indent as `converted_to_po`.
  - Tiered approval workflow: POs over Rs 100,000 threshold flagged as high-value requiring org_admin approval. Approval comments and mandatory rejection reason fields.
  - PO PDF generation via `/inventory/purchase-orders/:id/pdf` -- printable HTML with org info, vendor details, line items with GST breakdown, totals, prepared/approved by.
  - Partial delivery tracking: per-item received qty updates via `/inventory/purchase-orders/:id/delivery`, auto-calculates pending qty and delivery status (pending/partial/complete).
  - Status filter dropdown, from-indent source display, delivery status badges.
  - Schema: `inv_purchase_orders` has `branch_id`, `approval_comments`, `rejected_reason`, `delivery_status`, `created_by`; `inv_po_items` has `pending_qty`, `item_remarks`.
- **Goods Receipt Note (GRN)**: Full GRN lifecycle (pending/partial -> complete on approval). Features:
  - Manual GRN creation with vendor, branch, receiver, invoice details, and item search. Auto-number (GRN-YYYY-NNNN).
  - GRN from approved PO: select PO via `/inventory/grn/from-po/:poId`, auto-loads pending items with ordered/received/pending qty, auto-sets vendor.
  - Batch and expiry capture per item -- expiry date input only shown when item has `is_expiry_tracked = true`.
  - Auto QC checklist per item: 3 checkboxes (Condition OK?, Quantity Matches?, Expiry Valid?) stored on `inv_grn_items`.
  - Rejection handling: per-item rejected qty + rejection reason; any rejections auto-generate a Return Note (RN-YYYY-NNNN).
  - Return Note generation: printable HTML via `/inventory/grn/:id/return-note` with vendor details, rejected items table, QC status, acknowledgement section.
  - Approval workflow: pending/partial GRN must be approved; stock balance + stock ledger only updated on approval (not on creation).
  - PO delivery tracking integration: GRN from PO updates `inv_po_items.received_qty` and PO `delivery_status`.
  - List view with status filter, QC status badges, return note download.
  - Detail view: full GRN info, item table with QC check results (green/red icons), approve button.
  - Schema: `inv_grn` has `branch_id`, `qc_status`, `approved_by`, `approved_at`, `return_note_number`, `grn_type`; `inv_grn_items` has `qc_condition_ok`, `qc_qty_matches`, `qc_expiry_valid`, `rejection_reason`, `is_expiry_tracked`.
- **Stock Ledger & Balance**: Enhanced inventory tracking with real-time stock management. Features:
  - Real-time stock balance per item per batch per branch. Branch filter across all views.
  - Summary dashboard cards: unique items, total qty, stock value, low stock count, expiring/expired batch counts.
  - FEFO (First Expiry First Out) logic enforced on all issues -- earliest expiry batches issued first; FIFO fallback for non-expiry items.
  - Weighted Average Cost (WAC) valuation -- GST-compliant. WAC recalculated on every GRN approval using `(oldQty * oldCost + newQty * newCost) / totalQty`.
  - Item detail drill-down: click any stock row to see all batches/branches, WAC, total value, expiry status.
  - Stock Issue form: department selection, FEFO auto-batch selection, auto-generates issue number (ISS-YYYY-NNNN), records all batch deductions in ledger.
  - Stock Adjustment: enhanced with dedicated `inv_stock_adjustments` table, approval workflow, predefined reason codes, and full audit trail:
    - Positive reasons: stock_found, customer_return, patient_return, count_correction_up, transfer_in_manual, opening_balance, other_positive.
    - Negative reasons: breakage, damage, expiry_writeoff, theft_loss, count_correction_down, spillage, quality_reject, other_negative.
    - Mandatory authorization (authorizedBy field) and approval workflow (pending -> approved/rejected). Stock only updates on approval.
    - Auto-generated adjustment numbers (ADJ-YYYY-NNNN). Full audit trail: user, timestamp, reason code + detail, opening/closing qty.
    - Endpoints: `GET /inventory/adjustments`, `GET /inventory/adjustments/reason-codes`, `POST /inventory/stock/adjust`, `PATCH /inventory/adjustments/:id/approve|reject`.
  - Transaction ledger with filters: transaction type (GRN/issue/transfer/adjustment/return/disposal), date range, branch, item.
  - Ledger shows opening qty, in, out, closing qty per transaction line.
  - Schema: `inv_stock_ledger` has `branch_id`, `opening_qty`, `closing_qty`; `inv_stock_balance` has `branch_id`, `wac_value`.
  - Endpoints: `/inventory/stock/summary`, `/inventory/stock/item/:itemId`, `/inventory/stock/adjust`, enhanced `/inventory/issue` (FEFO), enhanced `/inventory/stock-ledger` (filters).

- **Stock Transfers (Inter-Branch)**: Full inter-branch stock transfer workflow. Features:
  - Two transfer types: **Push** (central store pushes to branches, auto-approved) and **Request** (branch requests from central/peer, requires approval).
  - Status workflow: `requested -> approved -> dispatched -> received` (or `rejected`).
  - Auto-generated transfer numbers (TRF-YYYY-NNNN).
  - On dispatch: FEFO-ordered stock deduction from source branch with ledger entry (Transfer OUT).
  - On receive: stock credit at destination branch with ledger entry (Transfer IN).
  - Schema: `inv_stock_transfers` has `from_branch_id`, `to_branch_id` (FK to auth_branches), `transfer_type`, `dispatched_by/at`, `received_by/at`, `approved_at`, `rejection_reason`.
  - Endpoints: `GET/POST /inventory/transfers`, `PATCH /inventory/transfers/:id/approve|reject|dispatch|receive`.
  - Frontend: create form with push/request toggle, branch selectors, item search, detail view with workflow progress indicator, action buttons per status.

### Authentication & Authorization Module
JWT-based authentication with role-based access control (RBAC) across 9 roles, branch scoping, and server-side session management.

### Administration / Master Setup Module
A dedicated Administration page (`/admin`) with 4 tabs for managing core hospital configuration:
- **Organisation Profile**: Legal identity (GSTIN, PAN, CIN, Drug License, Registration No.), org type (hospital/clinic/nursing home/etc.), contact details. Stored in `org_settings` table.
- **Branch Management**: Full CRUD for hospital branches/clinics/warehouses. Branch types (headquarters, branch, clinic, health_center, diagnostic_center, warehouse), central warehouse flag, user count per branch. Stored in `auth_branches` table with `branch_type`, `is_central_warehouse`, `email` columns.
- **User Management**: Admin UI to list, create, edit users and reset passwords. Role-based filtering, branch assignment. All 9 RBAC roles available. Strict Zod validation with `z.enum(ROLES)`.
- **Department Master**: Grid-based department management with active/inactive toggling. 26 departments seeded including clinical (General Medicine, Cardiology, ICU, OT, NICU) and support (CSSD, Laundry, Dietary, Housekeeping, Biomedical Engineering, Ambulance).
- **Security**: All admin API routes protected with `requireAuth` + `requireRole("org_admin", "branch_admin")`. Strict Zod schemas with `.strict()` on all mutation endpoints. Frontend sends Bearer tokens via `authFetch` utility reading from `localStorage("hims_access_token")`.

### Database Schema
Comprises 68+ tables covering all aspects of HIMS, including patient data, departmental information, appointments, billing, pathology, radiology, OT, HR management, inventory management, authentication, administration (org_settings), and AI-related embeddings.

# External Dependencies

- **AI Provider**: OpenAI (via Replit AI Integrations)
- **PDF Generation**: `pdfkit`, `bwip-js`
- **Authentication**: `bcryptjs`, `jsonwebtoken`
- **SMS Integration**: Twilio