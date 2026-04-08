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
- **Frontend Modules**: Dashboard, Patient Management, OPD & IPD, Pathology LIS, Radiology, Operation Theater, Appointments, and Settings.
- **Prescription System**: Digital/manual prescriptions, integrated pathology/radiology test ordering, formatted print layouts.
- **Billing System**: Auto-generated bills with JSONB items, payment tracking, invoice generation.
- **Government ID & Case System**: Integration of `aadhaarNumber` and `abhaId`; `cases` table for sequential numbering.
- **Pathology LIS - Result Entry & QC**: Age/gender-adjusted reference ranges, delta checks, two-level authorization, QC Log, Critical Value Alerts, PDF report generation.
- **Pathology Module Consolidation**: All pathology analytics, reports, and critical alerts consolidated into `/pathology` page. Analytics tab with KPI cards + 6 charts via `/api/pathology/analytics`. Reports tab includes embedded lab reports. Critical Alerts tab accessible via `?tab=alerts`. Dashboard links to it via a small badge. Standalone Lab Reports page removed; API endpoints remain for IPD/Consultation/PatientDetail.
- **Human Resources Module**: Employee Master, Attendance, Leave, Payroll, Duty Roster, Recruitment, Training, Compliance, Separation, Analytics, and Performance Appraisal.
- **Inventory Management System**: Item Master, Vendors, Indents/Purchase Requisitions, Purchase Orders, Goods Receipt Note (GRN), Stock Ledger & Balance, Stock Transfers, Stock Issuance, Department Returns, Expiry Tracking, Disposal. Includes 12 standard reports and Indian GST compliance module with 6 dedicated reports.
- **Integration Hooks**: APIs under `/api/inventory/integration/` for connecting inventory with other modules.
- **Barcode / QR Code Scanner**: Camera-based scanning integrated using `html5-qrcode`.
- **Physical Stock Count / Stocktaking**: Supports Full, Cycle, and Spot counts with variance calculation and approval workflow.
- **Rate Contract & Tender Management**: Full procurement lifecycle management including Rate Contracts, RFQ/Tender Management, Comparative Statement, Award & Convert, and Expiry Alerts.
- **Asset & Equipment Inventory**: Tracks hospital equipment lifecycle including Asset Register, AMC Management, Maintenance Tracking, Depreciation, Asset Transfer, and Condemnation & Disposal.
- **Consignment Stock Management**: Manages vendor-owned stock including Agreements, Agreement Items, Consignment Receipts, Consumption Recording, Invoice Generation, and Stock Balance Reporting.
- **Drug License & Narcotic Register**: Manages drug licenses and tracks controlled substance transactions with immutable ledgers, monthly reconciliation, and CDSCO inspection reports.
- **Cold Chain & Storage Condition Tracking**: Monitors temperature/humidity across Storage Zones, logs temperatures, detects breaches, and assesses impact. Includes IoT sensor hook.
- **Demand Forecasting & Auto-Indent**: Provides consumption forecasts, PAR level management, dead stock detection, and auto-generation of draft indents.
- **Budget Control Module**: Governs procurement budgets with allocation, real-time utilization tracking, budget gates on indents, mid-year revision workflow, and utilization dashboards.
- **IPD Bed Management Hierarchy**: Beds are displayed in a Block → Floor → Ward hierarchy with collapsible sections. The `wards` table has `block` (varchar) and `floor` (integer) columns. Each bed card shows bed number, patient name, and attending doctor name. Occupied beds are clickable and navigate to the patient's IPD overview. The beds API returns `block`, `floor`, `doctorName`, and `admissionId` via joins with wards, ipd_admissions, and doctors tables.
- **Authentication & Authorization Module**: JWT-based authentication, 9-role RBAC, branch scoping, server-side session management.
- **Administration / Master Setup Module**: Dedicated `/admin` page for Organization Profile, Branch Management, User Management, and Department Master.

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
`stock_count_schedules`, `stock_count_sheets`, `stock_count_approvals`, `consumption_history`, `par_levels`, `auto_indents`, `dead_stock_flags`, `assets`, `asset_amc`, `asset_maintenance`, `asset_depreciation_schedule`, `consignment_agreements`, `consignment_items`, `consignment_receipts`, `consignment_consumption`, `consignment_invoices`, `drug_licenses`, `schedule_classifications`, `controlled_substance_register`, `prescription_links`, `storage_zones`, `item_storage_zone_mapping`, `temperature_logs`, `cold_chain_alerts`, `patient_embeddings`, `inv_pos_transactions`, `inv_accounts_payable`, `inv_billing_queue`, `recall_notices`, `recall_branch_actions`, `drug_categories`, `drug_master`, `generic_brand_mapping`, `drug_interactions`, `drug_allergies_db`, `rack_locations`, `drug_rack_mapping`, `pharm_patients`, `pharm_prescriptions`, `pharm_prescription_items`, `pharm_medication_history`, `counters`, `dispense_orders`, `dispense_items`, `dispensing_labels`

## Inventory Column Names
- `inv_items`: `name` (NOT `item_name`), `item_code` (NOT `sku`), `unit_of_measure`
- `auth_branches`: `name` (NOT `branch_name`)
- `inv_stock_balance`: batch-level; aggregate with `SUM(current_qty) GROUP BY item_id, branch_id`
- Use `i.name AS item_name` and `ab.name AS branch_name` in SQL joins

## Product Recall / Lot Management
Recalls tab in Inventory for product recall and lot management:
- **Recall Notices**: Create recall for item+batch with source (vendor/manufacturer/regulatory/internal), severity (critical/major/minor), action (return/destroy/quarantine). Auto-generates recall number. Auto-scans all branches for affected stock.
- **Auto-Quarantine**: FEFO issuance excludes recalled batches. Manual issuance of recalled batch blocked with 400 error.
- **Branch Action Tracking**: Each branch confirms qty quarantined/returned/destroyed. Status flow: pending -> actioned -> verified.
- **Recall Closure**: Only after all branches verified. Resolve endpoint enforces this.
- **Patient Impact Report**: Unnests JSONB items from inv_issue_notes to find patients who received recalled batch. PDF export.
- **Recall Certificate PDF**: For regulatory submission with branch action summary.
- **Reports**: Active Recall Dashboard, Recall Register with filters, Recall History Report.
- **Tables**: `recall_notices`, `recall_branch_actions`
- **API Routes**: `/api/inventory/recalls/*` (dashboard/stats, check-batch, report/history, CRUD, branch-action, verify-branch, resolve, patient-impact)

## Pharmacy Module (Drug Database & Formulary Master)
Accessible at `/pharmacy` route. Full drug database management with 7 tabs:
- **Drug Master**: CRUD for drugs with search/filter by category, schedule, formulary status. Drug detail dialog with 4 sub-tabs (Details, Interactions, Alternatives, Rack Location). Bulk import via JSON.
- **Categories**: Tree view of drug categories (parent-child hierarchy). CRUD with parent category selection.
- **Formulary**: Toggle drugs in/out of formulary with filter buttons (All, In Formulary, Non-Formulary).
- **Interactions DB**: CRUD for drug-drug interactions with severity levels (severe/moderate/minor).
- **Interaction Checker**: Select 2+ drugs via native HTML selects to check for known interactions and allergy cross-reactivity. Uses base-name fuzzy matching for drug names.
- **Allergies DB**: CRUD for drug allergy/cross-reactivity database.
- **Rack Locations**: Visual rack/shelf/bin grid map with zone type badges and occupancy bars. CRUD for racks and drug-rack mappings.
- **Prescriptions**: Queue dashboard with real-time 15s refresh, status filters (Active Queue, New, Verified, Partial, On Hold, Completed, Cancelled). Prescription detail dialog with 3 sub-tabs: Items & Dispensing (verify/dispense/hold/cancel workflow), Validation Checks (auto-runs interaction + allergy + formulary + duplicate therapy + schedule checks), Patient History. Import from HMIS (pulls doctor prescriptions). New Prescription form with patient search/walk-in registration, drug selection from database, frequency/route/qty entry.
- **Patients**: Patient registry with search by name/phone/MRN. Patient detail dialog showing known allergies (red), current medications (blue), chronic conditions, and dispensing history. Quick walk-in registration. Links to HMIS patients when available.
- **Prescription Validation**: Auto-checks on prescription save: drug interactions (against other prescribed drugs AND current medications), allergy cross-reactivity (drug class + specific drug matching), formulary check (with generic alternatives), duplicate therapy check (same drug class), schedule compliance check (H1/X/narcotic require written Rx). Severity-based blocking: severe/contraindicated = hard block, moderate = warning, info = informational.
- **Dispensing Workflow**: Status flow: received -> under_verification -> verified -> partially_dispensed -> fully_dispensed. Hold/cancel/resume actions. Dispense All Pending button. Per-item tracking with qty_dispensed/qty_pending. Generic substitution support with reason recording.
- **Dispensing Counter**: Full dispensing workstation with queue management. Counter types: OPD, IPD, emergency, OTC. Workflow: queued -> in_progress -> ready_for_pickup -> dispensed/partially_dispensed. Features: pick list auto-generation with rack locations, barcode scan verification, dispensing label generation with warnings, patient counselling checklist, OTP-based handover verification, emergency dispensing bypass, priority ordering (normal/urgent/STAT). Split-screen workstation with prescription items table (left) and patient/prescription/workflow info panels (right). "Send to Dispensing" button on verified prescriptions creates dispense orders. Label preview shows drug name, dose, warnings, batch/expiry, pharmacy info.
- **Tables**: `drug_categories`, `drug_master`, `generic_brand_mapping`, `drug_interactions`, `drug_allergies_db`, `rack_locations`, `drug_rack_mapping`, `pharm_patients`, `pharm_prescriptions`, `pharm_prescription_items`, `pharm_medication_history`, `counters`, `dispense_orders`, `dispense_items`, `dispensing_labels`
- **API Routes**: `/api/pharmacy/*` (drugs, categories, formulary, interactions, check-interactions, allergies, racks, rack-mappings, stats, bulk-import, patients, prescriptions, prescriptions/queue, prescriptions/pending-hmis, prescriptions/:id/validate, prescriptions/:id/dispense, prescriptions/:id/status, prescriptions/import-hmis/:hmisId, substitutions/:drugMasterId, patients/:id/medication-history, prescriptions/stats/summary, counters, dispensing/stats, dispensing/orders, dispensing/orders/:id, dispensing/items/:id, dispensing/items/:id/label, dispensing/emergency)
- **Permissions**: `branch_admin`, `doctor`, `pharmacist`, `store_keeper`, `org_admin`

## Mobile PWA
Progressive Web App accessible at `/mobile` route (outside desktop Layout wrapper, no sidebar). Features:
- **PWA Infrastructure**: `manifest.json`, `sw.js` (offline caching + background sync), service worker registration in `main.tsx`
- **Offline Queue**: `offlineQueue.ts` — localStorage-based queue that syncs POST/PUT requests when back online
- **8 Mobile Screens**: Home (tile grid), GRN Scan, Stock Issue, Stock Count, Temp Log, My Approvals, Stock Lookup, Notifications
- **GRN Quick Scan**: `POST /api/inventory/grn/quick-scan` — simplified GRN for mobile barcode scanning (item + batch + qty)
- **Approvals**: Fetches pending indents, POs, stock adjustments; approve/reject inline
- **Stock Lookup**: Search items, view batch-level stock with expiry dates
- **Temp Log**: Log cold chain temperatures per zone
- **Sidebar Link**: "Mobile View" link with Smartphone icon in desktop sidebar footer
- **Camera Scanner**: Uses `html5-qrcode` for barcode/QR scanning on GRN, Stock Count, Stock Lookup screens