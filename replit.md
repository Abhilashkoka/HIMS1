# Overview

This project is a pnpm workspace monorepo for a Hospital Information Management System (HIMS) in TypeScript. It integrates OPD and IPD modules, digital prescriptions, lab/radiology reports, appointments, and extensive administrative settings. The system aims to streamline hospital operations, enhance patient care, and provide AI-driven clinical assistance. Key capabilities include comprehensive patient and visit management, a full Laboratory Information System (LIS), Radiology, IPD, Operation Theater booking, billing, government ID integration, case management, and robust inventory and pharmacy modules. The project's vision is to leverage AI for diagnosis suggestions, summarization, drug interaction checks, and semantic search of patient data, improving efficiency and clinical decision-making.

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
- **Billing System**: Auto-generated bills with payment tracking and invoice generation, including a central payment engine, OPD billing queue, and concession workflows.
- **Government ID & Case System**: Integrates `aadhaarNumber` and `abhaId` with validation and ABHA ID generation.
- **Pathology LIS**: Features age/gender-adjusted reference ranges, delta checks, two-level authorization, QC Log, Critical Value Alerts, and PDF report generation.
- **Human Resources Module**: Covers Employee Master, Attendance, Leave, Payroll, Recruitment, Training, and Performance Appraisal.
- **Inventory Management System**: Manages Item Master, Vendors, Indents, Purchase Orders, GRN, Stock Ledger, Transfers, Issuance, Returns, Expiry Tracking, Disposal, and Narcotic & Controlled Substance Register.
- **IPD Bed Management**: Hierarchical organization of beds by Block → Floor → Ward.
- **IPD Advance Deposit Management**: Full lifecycle management including bed blocking, deposit dashboard, final bill generation, and refunds.
- **Authentication & Authorization**: JWT-based authentication, 17-role RBAC system, branch scoping, and server-side session management. Granular access control for pharmacy modules.
- **Administration / Master Setup**: Dedicated `/admin` page for Organization Profile, Branch Management, User Management, and Department Master.
- **Billing Module (Stage 1 + Stage 2 + OPD Gate + Radiology Gate + OT Advances)**: At `/billing` with 16 sub-tabs. Stage 1 (Rate Config): Service Rate Master, Doctor Rate Card, Patient Category Matrix, Advance Deposit Rules, Surgery Advance Rules, Health Checkup Packages, GST/Tax Configuration, Central Payment Gate, Rate History. Stage 2 (Central Payment Engine): Create Bill, Bills & Payments, Receipts, Concessions. Stage 3 (OPD Billing Queue): appointment-linked billing. Stage 4 (Radiology Billing Queue): radiology order-linked billing with investigation itemization, contrast charges, slot booking for MRI/CT, emergency bypass. Stage 5 (OT Advances): OT surgery advance tracker with advance payment collection, cancellation with refund calculator (policy-based tiers), slot confirmation workflow. Concession workflow: amounts below role limit auto-approved; above limit stored as pending_approval. 19 database tables total (10 Stage 1 + 4 Stage 2 + 2 OPD + 1 Radiology: radiology_order_bills + 1 OT: ot_advance_requests). Bill numbers: BILL/YEAR/BRANCH/NNNN. Receipt numbers: RCP/YEAR/BRANCH/NNNN. Advance receipts: ADV/YEAR/NNNN. Backend: `billing-engine.ts` routes at `/billing/engine/*`, `/billing/appointment/*`, `/billing/radiology/*`, `/billing/ot/*`, `/opd/appointment/*`.
- **OPD Consultation Billing Gate**: Integrated workflow connecting appointments with billing, including auto-generated consultation bills, review visit waivers, emergency payment deadlines, and cancellation refunds. When an appointment is created, a consultation bill is auto-generated via `POST /billing/appointment/create-bill` using the doctor's rate card. Review visits within configurable window (default 7 days) auto-waive fees. Emergency appointments get 2-hour payment deadline. Cancellation refund: 100% if >24hrs before, 50% if <24hrs. Payment status badges shown on OPD Queue appointment cards (Paid/Pending/Emergency/Waived). Overdue payment alerts on billing queue. Payment gate API at `/billing/appointment/gate/:appointmentId` returns access_granted based on payment status. Appointments table extended with payment_status, bill_id, payment_deadline columns.
- **Pharmacy Module**: Full drug database, drug interaction/allergy checking, rack location management, dispensing workflow, OTC Sales, Billing & Insurance, Returns & Refund, Inventory, Patient Counselling, and Reporting. Includes specialized modules for Unit Dose Dispensing (UDD), Multidose Vial & Opened Package Tracking, Medication Reconciliation, Formulary Committee, Pharmacovigilance, Buffer Stock, IV Admixture & Compounding, LASA Drug Management, High-Alert Drug Management, Adverse Drug Event & Medication Error Reporting, and ABDM & e-Prescription Integration.
- **Patient Insurance & TPA Management**: Patient insurance registration, policy verification, pre-authorization management, and comprehensive TPA/Insurance management including cashless billing engine, discharge & claim submission, accounts receivable & reconciliation, and TPA reports & analytics. Includes pre-auth lifecycle with status tracking, TAT countdowns, TPA/Insurance rate cards, exclusions, co-pay rules, government schemes, and corporate accounts.
- **Accounts Receivable & Reconciliation**: Standalone module at `/accounts-receivable` for TPA receivable tracking and financial reconciliation. 6 sub-tabs: Dashboard (summary cards, breakdown, top TPA outstanding), TPA Ledger (filterable transaction log with running balance and finance sync status), Aging Analysis (TPA x age bucket matrix with snapshot save), Reconciliation (monthly auto-computed reconciliation per TPA with discrepancy tracking and approval workflow), TDS Tracker (quarterly TDS breakdown per TPA by financial year), Corporate Outstanding (outstanding vs credit limit with breach alerts). 3 DB tables: `tpa_receivables_ledger`, `tpa_monthly_reconciliation`, `tpa_aging_report_snapshots`. Backend: `accounts-receivable.ts` with `requireAuth`. UI: `AccountsReceivable.tsx`. Sidebar icon: BookOpen.
- **TPA Reports & Analytics**: Backend APIs in `tpa-reports.ts` powering 16 reports across Operational (preauth pending, preauth TAT compliance, query pending workload, active insurance admissions, discharge pending), Financial (outstanding aging with drill-down, settlement stats, deduction analysis, copay collection, scheme revenue, corporate outstanding, monthly reconciliation), and Performance (denial rate, query rate, preauth outcome, claim TAT with benchmarks) categories. Includes management dashboard summary endpoint with KPIs and chart datasets, plus CSV export for all report types. All endpoints support standard filters: date range, TPA ID, scheme, branch, with pagination.
- **TPA Report Center**: Report page at `/tpa-reports` with 4 tabs (Operational, Financial, Performance, Management). Operational: Pre-auth Pending, TAT Compliance, Query Pending, Active Insurance Admissions, Discharge Pending. Financial: Outstanding Aging (with drill-down), Claim Settlement, Deduction Analysis, Co-pay Collection, Scheme Revenue (with bar chart), Corporate Outstanding, Monthly Reconciliation. Performance: Denial Rate (with trend chart & top reasons), Query Rate, Pre-auth Approval Rate, Claim TAT (with benchmark comparison). All reports have consistent filter bar (date range, TPA, scheme, branch), sortable/paginated tables, CSV export, and TAT/threshold highlighting in red/amber. UI: `TpaReports.tsx`. Sidebar icon: BarChart3.
- **Fraud Detection & Audit Controls**: Module for automated fraud detection, manual reporting, alert investigation workflow, immutable audit trails, and bill amendment controls. Features: automated fraud detection engine (duplicate claims, upcoding, unbundling, inflated billing, impossible procedures, excessive duration, phantom billing), manual fraud reporting (with anonymous option), fraud alert dashboard with type/severity grouping, alert investigation workflow (assign, notes, resolve), immutable TPA audit trail for all entity changes, CSV/JSON export, bill amendment control with billing_manager approval. 3 DB tables: `fraud_alerts`, `audit_trail_tpa`, `bill_amendments`. Backend: `fraud-audit.ts` with RBAC via `requireRole`. UI: `FraudDashboard.tsx`, `AuditTrail.tsx`, `BillAmendments.tsx`. Sidebar icons: AlertTriangle, History, FilePenLine.
- **Emergency Drug & Crash Cart Management**: Inventory, daily checks, seal management, and compliance tracking for crash carts.
- **Mobile PWA**: Offers offline capabilities and mobile-optimized features for inventory, pharmacy, and TPA/insurance operations, including 7 TPA Coordinator screens.

# External Dependencies

- **AI Provider**: OpenAI (via Replit AI Integrations)
- **PDF Generation**: `pdfkit`, `bwip-js`
- **Authentication**: `bcryptjs`, `jsonwebtoken`
- **SMS Integration**: Twilio