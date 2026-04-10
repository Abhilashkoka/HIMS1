# Overview

This project is a pnpm monorepo for a Hospital Information Management System (HIMS) written in TypeScript. It integrates comprehensive modules for Outpatient (OPD) and Inpatient (IPD) departments, digital prescriptions, lab/radiology reporting, appointment management, and extensive administrative functionalities. The system's primary goal is to streamline hospital operations, enhance patient care through automation, and provide AI-driven clinical assistance for diagnosis suggestions, summarization, drug interaction checks, and semantic search of patient data.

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
The system utilizes a hybrid architecture consisting of a React frontend, an Express API backend, and a Python FastAPI service dedicated to LLM inference and clinical AI. API consistency is maintained through a centralized OpenAPI specification and a generated React client, with AI requests proxied from Express to FastAPI.

## UI/UX and Design
The frontend features a Swiss minimalist design, employing a pastel color palette and clear sidebar navigation. A mobile Progressive Web App (PWA) is available for offline capabilities and mobile-optimized user experiences.

## Key Feature Specifications
- **Comprehensive Modules**: Includes Dashboard, Patient Management, OPD & IPD, Pathology LIS, Radiology, Operation Theater, Appointments, HR, Inventory, Pharmacy, and Settings.
- **Prescription System**: Supports digital and manual prescriptions with integrated test ordering.
- **Billing System**: Features auto-generated bills, payment tracking, invoice generation, a central payment engine, OPD billing queue, concession workflows, and comprehensive financial reports.
- **Government ID & Case System**: Integrates and validates `aadhaarNumber` and `abhaId`, including ABHA ID generation.
- **Pathology LIS**: Provides age/gender-adjusted reference ranges, delta checks, two-level authorization, QC Log, Critical Value Alerts, and PDF report generation.
- **Inventory Management**: Manages item masters, vendors, indents, purchase orders, stock ledger, transfers, issuance, returns, expiry tracking, and narcotic/controlled substance registers.
- **IPD Management**: Includes bed management (hierarchical organization) and advance deposit management with full lifecycle tracking.
- **Authentication & Authorization**: JWT-based authentication with a 17-role RBAC system, branch scoping, and server-side session management.
- **Administration / Master Setup**: Dedicated `/admin` page for Organization Profile, Branch Management, User Management, and Department Master.
- **Pharmacy Module**: Encompasses drug database, interaction/allergy checking, rack location, dispensing workflow, OTC sales, billing, inventory, and specialized modules like Unit Dose Dispensing (UDD), Multidose Vial Tracking, Medication Reconciliation, Formulary Committee, Pharmacovigilance, Buffer Stock, IV Admixture, LASA/High-Alert Drug Management, ADE/Medication Error Reporting, and ABDM/e-Prescription Integration.
- **Patient Insurance & TPA Management**: Handles patient insurance registration, policy verification, pre-authorization management, cashless billing, claim submission, accounts receivable, and TPA reports/analytics.
- **Fraud Detection & Audit Controls**: Automated fraud detection, manual reporting, alert investigation workflow, immutable audit trails, and bill amendment controls.
- **Emergency Drug & Crash Cart Management**: Manages inventory, daily checks, seal management, and compliance for crash carts.
- **Blood Bank Management (Stage 1-9)**: At `/blood-bank` with 30 tabs. Stage 1: Configuration, Components (9), Blood Groups (8), TTI Tests (10), Storage Equipment, Deferrals (20), Compatibility Matrix. Stage 2: Donor Dashboard, Donors (registration/screening/eligibility), Active Deferrals, Camps, Appointments. Stage 3: Collection Stats, Donations (start/complete/abort), Blood Bags, Adverse Reactions. Stage 4: Component Separation, Processing, Quality Control. Stage 5: TTI Testing, Blood Grouping, Crossmatch. Stage 6: Stock Dashboard (available/reserved/expiring/expired stats, by-group breakdown, filterable inventory), Add to Stock (released bag -> inventory with storage location/shelf), Discards (reason tracking, method), Temperature Monitoring (per-equipment logs, range validation). Stage 7: Requisition Stats (pending/approved/issued/emergency), Requisitions (create/approve/reject workflow with urgency levels), Blood Issue (requisition-linked bag issue with crossmatch verification, return/transfusion tracking), Transfusion Records (pre/post vitals, reaction monitoring, outcome). Stage 8: Donor Statistics, Collection Trends, Wastage Analysis, Stock Utilization, TTI Positivity Rates, Component Production (all analytics/read-only reports). Stage 9: Transfusion Reactions (hemovigilance reporting with category/severity/imputability, investigation workflow, SHOT reporting), Lookback/Traceback (donor/recipient investigation cases), Regulatory Compliance (license/inspection/audit/accreditation tracking with due dates and status workflow). Release gate: requires all mandatory TTI non-reactive + no QC failures. 33 DB tables total (30 + 3 hemovigilance). 39 tabs total. Backend: `blood-bank.ts`. Sidebar: Droplets icon.

# External Dependencies

- **AI Provider**: OpenAI (via Replit AI Integrations)
- **PDF Generation**: `pdfkit`, `bwip-js`
- **Authentication**: `bcryptjs`, `jsonwebtoken`
- **SMS Integration**: Twilio