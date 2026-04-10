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
- **Billing Module (Stage 1 + Stage 2 + OPD Gate + Radiology Gate + OT Advances)**: At `/billing` with 16 sub-tabs. Stage 1 (Rate Config): Service Rate Master, Doctor Rate Card, Patient Category Matrix, Advance Deposit Rules, Surgery Advance Rules, Health Checkup Packages, GST/Tax Configuration, Central Payment Gate, Rate History. Stage 2 (Central Payment Engine): Create Bill, Bills & Payments, Receipts, Concessions. Stage 3 (OPD Billing Queue): appointment-linked billing. Stage 4 (Radiology Billing Queue): radiology order-linked billing with investigation itemization, contrast charges, slot booking for MRI/CT, emergency bypass. Stage 5 (OT Advances): OT surgery advance tracker with advance payment collection, cancellation with refund calculator (policy-based tiers), slot confirmation workflow. Concession workflow: amounts below role limit auto-approved; above limit stored as pending_approval. 19 database tables total (10 Stage 1 + 4 Stage 2 + 2 OPD + 1 Radiology: radiology_order_bills + 1 OT: ot_advance_requests). Bill numbers: BILL/YEAR/BRANCH/NNNN. Receipt numbers: RCP/YEAR/BRANCH/NNNN. Advance receipts: ADV/YEAR/NNNN. Backend: `billing-engine.ts` routes at `/billing/engine/*`, `/billing/appointment/*`, `/billing/radiology/*`, `/billing/ot/*`, `/opd/appointment/*`.
- **OPD Consultation Billing Gate**: Integrated workflow connecting appointments with billing. When an appointment is created, a consultation bill is auto-generated via `POST /billing/appointment/create-bill` using the doctor's rate card. Review visits within configurable window (default 7 days) auto-waive fees. Emergency appointments get 2-hour payment deadline. Cancellation refund: 100% if >24hrs before, 50% if <24hrs. Payment status badges shown on OPD Queue appointment cards (Paid/Pending/Emergency/Waived). Overdue payment alerts on billing queue. Payment gate API at `/billing/appointment/gate/:appointmentId` returns access_granted based on payment status. Appointments table extended with payment_status, bill_id, payment_deadline columns.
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