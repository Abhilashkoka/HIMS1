# Overview

This project is a pnpm workspace monorepo for a Hospital Information Management System (HIMS) in TypeScript. It integrates OPD and IPD modules, digital prescriptions, lab and radiology reports, appointments, and extensive administrative settings. The system aims to streamline hospital operations, enhance patient care, and provide AI-driven clinical assistance. Key capabilities include comprehensive patient and visit management, a full Laboratory Information System (LIS), Radiology, IPD, Operation Theater booking, billing, government ID integration, case management, and robust inventory and pharmacy modules. The vision is to leverage AI for diagnosis suggestions, summarization, drug interaction checks, and semantic search of patient data, improving efficiency and clinical decision-making.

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
The system is composed of several artifacts: a React frontend, an Express API backend handling HIMS logic and proxying AI requests, and a Python FastAPI service for LLM inference and clinical AI. A centralized OpenAPI specification and generated React client ensure API consistency. Database management is handled via Drizzle ORM.

## AI Service Communication
The Express backend proxies AI-related requests (diagnosis, summarization, drug interaction, lab interpretation, semantic search) to the FastAPI microservice, leveraging vector embeddings for efficient data retrieval.

## UI/UX and Design
The frontend employs a Swiss minimalist design with a pastel color palette and clean sidebar navigation, focusing on clarity and ease of use.

## Key Feature Specifications
- **Frontend Modules**: Comprehensive modules for Dashboard, Patient Management, OPD & IPD, Pathology LIS, Radiology, Operation Theater, Appointments, and Settings.
- **Prescription System**: Supports digital/manual prescriptions, integrated pathology/radiology test ordering, and formatted print layouts.
- **Billing System**: Features auto-generated bills with JSONB items, payment tracking, and invoice generation.
- **Government ID & Case System**: Integrates government IDs like `aadhaarNumber` and `abhaId`, and manages cases with sequential numbering.
- **Pathology LIS - Result Entry & QC**: Includes age/gender-adjusted reference ranges, delta checks, two-level authorization, QC Log, Critical Value Alerts, and PDF report generation. Pathology analytics and reports are consolidated on a dedicated page.
- **Human Resources Module**: Covers Employee Master, Attendance, Leave, Payroll, Duty Roster, Recruitment, Training, Compliance, Separation, Analytics, and Performance Appraisal.
- **Inventory Management System**: Manages Item Master, Vendors, Indents/Purchase Requisitions, Purchase Orders, GRN, Stock Ledger & Balance, Transfers, Issuance, Returns, Expiry Tracking, and Disposal. Includes barcode/QR scanning, physical stock count, rate contract, tender management, asset/equipment inventory, consignment stock, drug license/narcotic register, cold chain tracking, demand forecasting, and budget control. Features an NDPS Act-compliant Narcotic & Controlled Substance Register with write-once ledger enforcement, mandatory witness tracking, correction workflow (dual-signature cross-referenced entries), destruction records (two-witness), daily/monthly stock reconciliation with variance alerts for branch_manager/compliance_officer roles, and government-format PDF reports (NDPS Form 6 register and Form 1 annual return). Database tables: `narcotic_register`, `narcotic_stock_reconciliation`, `narcotic_variance_alerts`.
- **IPD Bed Management**: Organizes beds hierarchically (Block → Floor → Ward) with patient and doctor information, and navigation to patient IPD overviews.
- **Authentication & Authorization**: Implements JWT-based authentication, a 9-role RBAC system, branch scoping, and server-side session management.
- **Administration / Master Setup**: A dedicated `/admin` page for managing Organization Profile, Branch Management, User Management, and Department Master.
- **Pharmacy Module**: Provides a full drug database (CRUD, categories, formulary), drug interaction and allergy databases with checking functionalities, rack location management, prescription queue dashboard, a comprehensive dispensing workflow with validation checks, generic substitution, and label generation, an OTC Sales / POS Counter with session management, drug search, cart, GST calculation, payment modes (cash/UPI/card), receipt generation, transaction void/return, sales history, and session close with cash reconciliation, a Billing & Insurance module with pharmacy bill creation (OPD/IPD/retail/insurance types), TPA/insurance master management, insurance claim pipeline with status tracking, credit account management (corporate/govt/staff), IPD charge posting, discount management, and billing statistics dashboard, a Returns & Refund Management module with return counter (bill lookup + manual entry), IPD discharge return checklist, condition-based stock actions (reinstate/quarantine/dispose), multiple refund modes (cash/credit note/bill adjustment), return history with filters, and return reports by type, and a Pharmacy Inventory Management module with stock ledger (summary and batch views), near-expiry dashboard (expired/critical/warning/watch tiers), pharmacy indents (manual + auto-indent candidates from consumption analysis), drug consumption analytics (top drugs, monthly trend charts), DSoH risk matrix (critical/low/adequate/overstocked classification), and cold chain inventory dashboard, and a Patient Counselling & Medication Adherence module with counselling session recording (drug-specific checklists by category, understanding level tracking, follow-up scheduling, multi-language support), medication reminders (configurable times, SMS/WhatsApp/push channels, refill countdown), adherence tracking (MPR calculation, risk classification), patient feedback collection (star ratings, distribution charts, negative feedback alerting), and a WhatsApp notification hook, and a Reporting & Compliance Dashboard with management KPI dashboard (revenue, prescriptions, near-expiry, stockout risk, satisfaction), revenue trend charts, top-selling drugs, dispensing TAT tracking, patient satisfaction trends, operational reports (daily dispensing, counter-wise sales, pending prescriptions), inventory reports (stock statement, dead stock, ABC analysis, stock valuation by category), financial reports (daily sales register, GST register for GSTR-1, revenue summary, insurance claims tracking), and compliance reports (Schedule H/H1 dispensing log, narcotic register per NDPS Act Form 6, NABH pharmacy quality indicators audit).
- **Multi-Pharmacy & Branch Management**: Pharmacy network map with KPI overview (total pharmacies, stock value, units, pending transfers), pharmacy cards grouped by type (main/satellite/emergency/OTC kiosk) with stock metrics and license tracking, inter-pharmacy transfer workflow (request/approve/dispatch/receive with transactional stock movement), cross-pharmacy drug lookup across all locations, consolidated org-wide stock view with pharmacy-wise breakdown, and pharmacy management CRUD (drug license, responsible pharmacist assignment, operating hours, 24x7 flag, prescription routing, parent-child hierarchy).
- **Pharmacy Cross-Module Integrations**: 16 API endpoints connecting Pharmacy to other HIMS modules via internal hooks: OPD integration (new prescription fetch + acknowledge/import), IPD integration (active medication orders for admissions, ward drug issue confirmation with stock deduction, discharge return list), Billing integration (pharmacy charge posting to patient bills, insurance/TPA coverage lookup with credit accounts), Inventory integration (transactional stock deduction on dispense, stock reinstatement on returns, drug stock and batch lookup), HR integration (licensed pharmacist listing, pharmacy counter login as attendance event), and Doctor/Patient Master integration (patient allergy profile with clinical + pharmacy-recorded allergies, current medication history, prescribing doctor profile verification). All POST endpoints use Zod schema validation with positive quantity enforcement. Supporting tables: `ipd_medication_issues`, `stock_movement_log`, `pharm_patient_allergies`. File: `pharmacy-integrations.ts`.
- **Mobile PWA**: A Progressive Web App accessible at `/mobile` offers offline capabilities and essential mobile-optimized features. Inventory section: GRN scanning, stock issuance, stock count, temperature logging, approvals, stock lookup. Pharmacy section: prescription queue (live queue with accept/process actions), quick dispense (scan prescription QR/barcode, review items, patient OTP confirmation), drug stock lookup (cross-pharmacy search with barcode scan), near-expiry alerts (tiered dashboard: expired/critical/warning/watch with one-tap actions), narcotic log entry (NDPS Act-compliant form for ward pharmacists), counselling checklist (mobile-friendly patient bedside checklist completion with understanding tracking), pharmacy cold chain temperature logging, and My Tasks dashboard (pending prescriptions, near-expiry counts, counselling, transfer requests).

# External Dependencies

- **AI Provider**: OpenAI (via Replit AI Integrations)
- **PDF Generation**: `pdfkit`, `bwip-js`
- **Authentication**: `bcryptjs`, `jsonwebtoken`
- **SMS Integration**: Twilio