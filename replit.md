# Overview

This project is a pnpm workspace monorepo for a Hospital Information Management System (HIMS) in TypeScript, integrating OPD and IPD modules, digital prescriptions, lab/radiology reports, appointments, and extensive administrative settings. Its core purpose is to streamline hospital operations, enhance patient care, and provide AI-driven clinical assistance. Key capabilities include comprehensive patient and visit management, a full Laboratory Information System (LIS), Radiology, IPD, Operation Theater booking, billing, government ID integration, case management, and robust inventory and pharmacy modules. The vision is to leverage AI for diagnosis suggestions, summarization, drug interaction checks, and semantic search of patient data, improving efficiency and clinical decision-making.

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
The system uses a hybrid architecture with a React frontend, an Express API backend, and a Python FastAPI service for LLM inference and clinical AI. A centralized OpenAPI specification and generated React client ensure API consistency, with AI requests proxied from Express to FastAPI.

## UI/UX and Design
The frontend employs a Swiss minimalist design with a pastel color palette and clean sidebar navigation. A mobile PWA is available at `/mobile` for offline capabilities and mobile-optimized features.

## Key Feature Specifications
- **Comprehensive Modules**: Dashboard, Patient Management, OPD & IPD, Pathology LIS, Radiology, Operation Theater, Appointments, and Settings.
- **Prescription System**: Digital/manual prescriptions with integrated test ordering.
- **Billing System**: Auto-generated bills with JSONB items, payment tracking, and invoice generation.
- **Government ID & Case System**: Integrates `aadhaarNumber` and `abhaId` with validation and ABHA ID generation.
- **Pathology LIS**: Features age/gender-adjusted reference ranges, delta checks, two-level authorization, QC Log, Critical Value Alerts, and PDF report generation.
- **Human Resources Module**: Covers Employee Master, Attendance, Leave, Payroll, Recruitment, Training, and Performance Appraisal.
- **Inventory Management System**: Manages Item Master, Vendors, Indents, Purchase Orders, GRN, Stock Ledger, Transfers, Issuance, Returns, Expiry Tracking, Disposal, and Narcotic & Controlled Substance Register.
- **IPD Bed Management**: Hierarchical organization of beds by Block → Floor → Ward.
- **Authentication & Authorization**: JWT-based authentication, 17-role RBAC system, branch scoping, and server-side session management. Roles: org_admin, branch_admin, branch_manager, billing_manager, compliance_officer, doctor, nurse, receptionist, pharmacist, pharmacy_manager, senior_pharmacist, pharmacy_technician, billing_cashier, auditor, lab_tech, store_keeper, accountant. Pharmacy module enforces granular read/write access per sub-module (dispensing, pos_billing, returns, stock, counselling, reports, high_alert, lasa, ade, crash_cart, compounding, udd, pvgi, buffer, formulary, med_recon, vial_tracking, abdm, branches) via `requirePharmacyAccess` middleware. Auditor role is read-only across all modules. Frontend filters pharmacy tabs based on user role.
- **Administration / Master Setup**: Dedicated `/admin` page for Organization Profile, Branch Management, User Management, and Department Master.
- **Billing Module (Stage 1 + Stage 2)**: At `/billing` with 13 sub-tabs. Stage 1 (Rate Config): Service Rate Master (full CRUD with effective date versioning, GST config), Doctor Rate Card (per-doctor visit-type rates), Patient Category Matrix (service x category rate grid), Advance Deposit Rules (per admission type with top-up triggers), Surgery Advance Rules (procedure-specific advances with cancellation policy builder), Health Checkup Packages (service bundle builder with savings display), GST/Tax Configuration (exempt vs taxable services), Central Payment Gate (per-service payment check + emergency override for billing_manager), Rate History (timeline of all rate changes). Stage 2 (Central Payment Engine): Create Bill (patient search, service search from rate master, line items with qty/rate/discount/GST, concession with role-based limits, bill summary, draft/finalize), Bills & Payments (filterable bill list with status/type filters, inline Pay button opening split payment dialog with cash/UPI/card/NEFT/cheque modes, change calculation for cash, bill cancellation with reason), Receipts (receipt list with view details dialog, payment reversal with negative mirror entry for audit trail), Concessions (pending approval queue with approve/full-waiver actions, role-based limits: billing_executive 10%/500, billing_manager 30%/5000, org_admin unlimited). Concession workflow: amounts below role limit auto-approved and applied immediately; above limit stored as pending_approval without modifying financials until manager approval. Overpayment validation prevents collecting more than balance due. 14 database tables total (10 Stage 1 + 4 Stage 2: patient_bills, payment_receipts, payment_gate_log, cash_denominations). Bill numbers: BILL/YEAR/BRANCH/NNNN via sequence. Receipt numbers: RCP/YEAR/BRANCH/NNNN via sequence. Backend: `billing-engine.ts` routes at `/billing/engine/*`. Payment engine API endpoints: bills CRUD, split payment collection, receipt management, concession workflow, gate check, service search, stats.
- **Pharmacy Module**: Full drug database, drug interaction/allergy checking, rack location management, dispensing workflow, OTC Sales, Billing & Insurance, Returns & Refund, Inventory, Patient Counselling, and Reporting.
- **Unit Dose Dispensing (UDD) Module**: Inpatient pharmacy UDD workflow with medication order management, administration schedules, cart fill, electronic MAR, and reconciliation.
- **Multidose Vial & Opened Package Tracking**: Tracks opened multidose vials and non-drug packages, calculating beyond-use dates (BUD) and providing expiry alerts.
- **Medication Reconciliation Module**: NABH-compliant reconciliation for admission, transfer, and discharge, with BPMH entry, discrepancy detection, and pharmacist review.
- **Formulary Committee & Revision Workflow**: Manages drug addition/removal requests, committee meetings, approval workflows, and implementation tracking.
- **Pharmacovigilance & Drug Quality Module**: Drug quality complaint management, PvPI-format ADR reporting, safety signal detection, and regulatory reporting.
- **Buffer Stock & Critical Drug Compliance**: Manages critical drug lists, buffer days, real-time compliance monitoring, and escalation protocols.
- **IV Admixture & Compounding Module**: Supports sterile compounding, TPN, chemotherapy preparation, quality control, and clean room management.
- **LASA Drug Management**: Look-Alike Sound-Alike (LASA) drug safety module with seeded pairs, TALL MAN lettering, and risk-based dispensing alerts.
- **High-Alert Drug Management**: ISMP/NABH-compliant program with double-check workflow, storage compliance, and dispense logging.
- **Adverse Drug Event & Medication Error Reporting**: Patient safety incident management with ADE reporting, RCA investigations, and CAPA tracking.
- **ABDM & e-Prescription Integration**: ABHA ID patient linking, consent management, e-Prescription import from multiple sources, and FHIR MedicationRequest parsing.
- **Patient Insurance Registration & Policy Verification**: Manages patient-level insurance profiles, eligibility verification (TPA/Direct/Government/Corporate), and admission linking.
- **Pre-Authorization Management**: Full pre-auth lifecycle module with status tracking, TAT countdowns, creation wizard, query response, and document management.
- **TPA / Insurance Management**: Manages Third Party Administrators, insurance companies, rate cards, exclusions, sub-limits, co-pay rules, government schemes, and corporate accounts.
- **Cashless Billing Engine**: Comprehensive insurance billing module for IPD admissions, providing live bill views, auto-classification of charges, package billing, and interim/final bill generation.
- **Discharge & Claim Submission**: End-to-end insurance claim lifecycle management with claim creation, query tracking, settlement recording, and dispute management.
- **Accounts Receivable & Reconciliation**: Standalone module at `/accounts-receivable` for TPA receivable tracking and financial reconciliation. 6 sub-tabs: Dashboard (summary cards, breakdown, top TPA outstanding), TPA Ledger (filterable transaction log with running balance and finance sync status), Aging Analysis (TPA x age bucket matrix with snapshot save), Reconciliation (monthly auto-computed reconciliation per TPA with discrepancy tracking and approval workflow), TDS Tracker (quarterly TDS breakdown per TPA by financial year), Corporate Outstanding (outstanding vs credit limit with breach alerts). 3 DB tables: `tpa_receivables_ledger`, `tpa_monthly_reconciliation`, `tpa_aging_report_snapshots`. Backend: `accounts-receivable.ts` with `requireAuth`. UI: `AccountsReceivable.tsx`. Sidebar icon: BookOpen.
- **TPA Reports & Analytics**: Backend APIs in `tpa-reports.ts` powering 16 reports across Operational (preauth pending, preauth TAT compliance, query pending workload, active insurance admissions, discharge pending), Financial (outstanding aging with drill-down, settlement stats, deduction analysis, copay collection, scheme revenue, corporate outstanding, monthly reconciliation), and Performance (denial rate, query rate, preauth outcome, claim TAT with benchmarks) categories. Includes management dashboard summary endpoint with KPIs and chart datasets, plus CSV export for all report types. All endpoints support standard filters: date range, TPA ID, scheme, branch, with pagination.
- **TPA Report Center**: Report page at `/tpa-reports` with 4 tabs (Operational, Financial, Performance, Management). Operational: Pre-auth Pending, TAT Compliance, Query Pending, Active Insurance Admissions, Discharge Pending. Financial: Outstanding Aging (with drill-down), Claim Settlement, Deduction Analysis, Co-pay Collection, Scheme Revenue (with bar chart), Corporate Outstanding, Monthly Reconciliation. Performance: Denial Rate (with trend chart & top reasons), Query Rate, Pre-auth Approval Rate, Claim TAT (with benchmark comparison). All reports have consistent filter bar (date range, TPA, scheme, branch), sortable/paginated tables, CSV export, and TAT/threshold highlighting in red/amber. UI: `TpaReports.tsx`. Sidebar icon: BarChart3.
- **Fraud Detection & Audit Controls**: Module at `/fraud-dashboard`, `/audit-trail`, and `/bill-amendments` for billing fraud detection and audit controls. Features: automated fraud detection engine (duplicate claims, upcoding, unbundling, inflated billing, impossible procedures, excessive duration, phantom billing), manual fraud reporting (with anonymous option), fraud alert dashboard with type/severity grouping, alert investigation workflow (assign, notes, resolve), immutable TPA audit trail for all entity changes, CSV/JSON export, bill amendment control with billing_manager approval. 3 DB tables: `fraud_alerts`, `audit_trail_tpa`, `bill_amendments`. Backend: `fraud-audit.ts` with RBAC via `requireRole`. UI: `FraudDashboard.tsx`, `AuditTrail.tsx`, `BillAmendments.tsx`. Sidebar icons: AlertTriangle, History, FilePenLine.
- **Emergency Drug & Crash Cart Management**: Inventory, daily checks, seal management, and compliance tracking for crash carts.
- **Mobile PWA**: Offers offline capabilities and mobile-optimized features for inventory, pharmacy, and TPA/insurance operations. Includes 7 TPA Coordinator screens: Pre-Auth Queue (live list with TAT countdown), Quick Pre-Auth Submit (3-step form with camera doc attachment), Query Alerts (pre-auth + claims tabs with doc response), Claim Status Lookup (search by claim# or patient name), Outstanding Snapshot (AR dashboard KPIs + aging cards per TPA), Settlement Entry (UTR/amount/date form with AR ledger posting), and Document Scanner (camera capture with record linking). Supports hash-based deep linking and push notification stubs.

# External Dependencies

- **AI Provider**: OpenAI (via Replit AI Integrations)
- **PDF Generation**: `pdfkit`, `bwip-js`
- **Authentication**: `bcryptjs`, `jsonwebtoken`
- **SMS Integration**: Twilio