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
The system uses a hybrid architecture comprising a React frontend, an Express API backend, and a Python FastAPI service for LLM inference and clinical AI. A centralized OpenAPI specification and generated React client ensure API consistency.

## AI Service Communication
The Express backend proxies AI-related requests (diagnosis, summarization, drug interaction, lab interpretation, semantic search) to the FastAPI microservice, leveraging vector embeddings.

## UI/UX and Design
The frontend employs a Swiss minimalist design with a pastel color palette and clean sidebar navigation, focusing on clarity and ease of use. A mobile PWA is available at `/mobile` for offline capabilities and mobile-optimized features.

## Key Feature Specifications
- **Comprehensive Modules**: Dashboard, Patient Management, OPD & IPD, Pathology LIS, Radiology, Operation Theater, Appointments, and Settings.
- **Prescription System**: Digital/manual prescriptions with integrated test ordering and formatted print layouts.
- **Billing System**: Auto-generated bills with JSONB items, payment tracking, and invoice generation.
- **Government ID & Case System**: Integrates `aadhaarNumber` and `abhaId`, manages cases with sequential numbering. ABHA ID generation via ABDM flow with mock service layer (env var `ABDM_MODE=mock|sandbox|production`). Aadhaar validation uses Verhoeff checksum algorithm. Shared validation library at `lib/shared`. Backend ABHA endpoints: POST `/api/abha/aadhaar/otp`, POST `/api/abha/aadhaar/verify`, POST `/api/abha/create`. Frontend has multi-step ABHA generation modal in patient registration.
- **Pathology LIS**: Features age/gender-adjusted reference ranges, delta checks, two-level authorization, QC Log, Critical Value Alerts, and PDF report generation.
- **Human Resources Module**: Covers Employee Master, Attendance, Leave, Payroll, Duty Roster, Recruitment, Training, Compliance, Separation, Analytics, and Performance Appraisal.
- **Inventory Management System**: Manages Item Master, Vendors, Indents/Purchase Requisitions, Purchase Orders, GRN, Stock Ledger & Balance, Transfers, Issuance, Returns, Expiry Tracking, Disposal, barcode/QR scanning, physical stock count, rate contract, tender management, asset/equipment inventory, consignment stock, drug license/narcotic register, cold chain tracking, demand forecasting, and budget control. Includes an NDPS Act-compliant Narcotic & Controlled Substance Register.
- **IPD Bed Management**: Hierarchical organization of beds by Block → Floor → Ward with patient and doctor information.
- **Authentication & Authorization**: JWT-based authentication, a 9-role RBAC system, branch scoping, and server-side session management.
- **Administration / Master Setup**: Dedicated `/admin` page for Organization Profile, Branch Management, User Management, and Department Master.
- **Pharmacy Module**: Full drug database, drug interaction/allergy checking, rack location management, dispensing workflow, OTC Sales / POS Counter, Billing & Insurance, Returns & Refund Management, Pharmacy Inventory Management with stock ledger and near-expiry dashboard, Patient Counselling & Medication Adherence with WhatsApp notifications, and a Reporting & Compliance Dashboard.
- **Unit Dose Dispensing (UDD) Module**: Inpatient pharmacy UDD workflow with medication order management (create, modify, hold, discontinue), auto-generated administration schedules from configurable frequency mappings (OD/BD/TDS/QDS/Q4H/Q6H/Q8H/Q12H/HS/STAT/PRN with runtime config via `udd_frequency_config` table and GET/PUT `/pharmacy/udd/frequency-config` endpoints), cart fill workflow with two-pharmacist verification (server-side packed-item completeness enforcement), electronic MAR (time-grid with color-coded status), PRN request workflow with review/approve/reject/dispense UI and minimum interval enforcement, reconciliation views by ward/date/shift with discrepancy summary, and ward pharmacy dashboard. Tables: `udd_medication_orders`, `udd_administration_schedule`, `udd_cart_fills`, `udd_cart_fill_items`, `medication_administration_records`, `udd_prn_requests`, `udd_frequency_config`. API: `pharmacy-udd.ts`. UI: `UddDashboard.tsx`, `UddMedicationOrders.tsx`, `UddCartFill.tsx`, `UddMar.tsx`, `UddReconciliation.tsx`, `UddPrnWorkflow.tsx` integrated as 6 tabs in Pharmacy module.
- **Multi-Pharmacy & Branch Management**: Pharmacy network map, inter-pharmacy transfer workflow, cross-pharmacy drug lookup, consolidated org-wide stock view, and pharmacy management CRUD.
- **LASA Drug Management**: Look-Alike Sound-Alike (LASA) drug safety module with seeded pairs, TALL MAN lettering, risk-based dispensing alerts, incident reporting, and compliance reports.
- **High-Alert Drug Management**: ISMP/NABH-compliant program with drug master list, mandatory double-check workflow, manager override, daily storage compliance checklist, and dispense log.
- **Adverse Drug Event & Medication Error Reporting**: Patient safety incident management with medication error reporting, ADE reporting (Naranjo Scale auto-scoring), PvPI reporting, RCA investigations, and CAPA tracking.
- **IV Admixture & Compounding Module**: Sterile compounding, TPN, chemotherapy preparation, and quality control. Order types: IV admixture, TPN, chemotherapy, topical, oral liquid, custom. 9 seeded formulation templates (Adult/Pediatric TPN, Vancomycin IV, Amphotericin B, 5-FU, Cisplatin, Hydrocortisone cream, Oral Morphine, KCl). 3 seeded clean rooms (laminar flow ISO 5, BSC ISO 5, general ISO 8). Preparation workflow: order -> clean room assignment (cert validation) -> ingredient verification -> preparation with batch numbering -> quality checks (visual/pH/osmolality/sterility/particulate) -> ready -> dispense. BUD auto-calculated per USP guidelines by ISO class and storage. Chemotherapy: oncologist + pharmacist dual sign-off, independent double-check enforced. Enhanced label generation with patient name/MRN/ward, ingredient list, warning labels (CYTOTOXIC, FOR IV USE ONLY), infusion duration, and print support. Clean room management with environment monitoring (temperature/humidity/pressure/particle count, within-spec auto-calculation), cleaning logs, and certification renewal. Chemo Safety tab with PPE verification checklist (9-item with dual verification), cytotoxic waste disposal tracking (witness-verified), and spill incident management (severity-graded, exposure tracking). Priority handling (STAT/urgent/routine), activity log. Tables: `compounding_orders`, `compounding_formulations`, `compounding_records`, `clean_rooms`, `compounding_quality_checks`, `compounding_templates`, `clean_room_env_logs`, `clean_room_cleaning_logs`, `chemo_ppe_checklists`, `chemo_waste_records`, `chemo_spill_logs`. File: `pharmacy-compounding.ts`, UI: `PharmacyCompounding.tsx` with 5 sub-tabs (Orders, Clean Rooms, Chemo Safety, Templates, Activity Log). Integrated as "IV Compounding" tab in Pharmacy module.
- **Emergency Drug & Crash Cart Management**: Crash cart inventory, daily checks, seal management, and compliance tracking with auto-triggered replenishment.
- **Buffer Stock & Critical Drug Compliance**: Critical drug list management with criticality reasons (life-saving, no local substitute, sole supplier, long lead time, regulatory mandate) and configurable buffer days (default 90). Real-time buffer compliance monitoring with traffic-light DoH (Days on Hand) gauges (green/yellow/orange/red/black). Escalation protocol: 60d alert to pharmacy manager, 30d escalate to admin+CMO, stockout triggers EMERGENCY PROCUREMENT flag. Monthly buffer stock assessments with auto-calculation (current stock / avg daily consumption), compliance percentage, submit/approve workflow for NABH audit. NLEM (National List of Essential Medicines) drug tagging and availability reporting. Reports: compliance summary, NLEM availability, stockout history, emergency procurement log. Tables: `critical_drug_list`, `buffer_stock_assessments`, `buffer_stock_items`, `critical_drug_alerts`. File: `pharmacy-buffer.ts`, UI: `PharmacyBuffer.tsx` with 6 sub-tabs (Dashboard, Critical Drug List, Buffer Compliance, Alert Center, Assessments, Reports). Integrated as "Buffer Stock" tab in Pharmacy module.
- **Pharmacovigilance & Drug Quality Module**: Drug quality complaint management (substandard/spurious/falsified/counterfeit detection), PvPI-format ADR reporting with Naranjo Algorithm auto-scoring (definite/probable/possible/doubtful), three-tier regulatory reporting (Manufacturer -> State Drug Controller -> CDSCO SSFFC), safety signal detection (drugs with 3+ ADR reports auto-flagged), standalone Naranjo Calculator, and comprehensive reporting (complaint log, ADR log, signal detection, annual summary with monthly trend charts). Tables: `drug_quality_complaints`, `pvpi_adr_reports`. File: `pharmacy-pvgi.ts`, UI: `PharmacyPvgi.tsx` with 6 sub-tabs (Dashboard, Drug Quality, ADR Reports, Naranjo Calculator, Signal Detection, Reports). Integrated as "Pharmacovigilance" tab in Pharmacy module.
- **Pharmacy Cross-Module Integrations**: 16 API endpoints connecting Pharmacy to OPD, IPD, Billing, Inventory, HR, and Doctor/Patient Master modules.
- **Mobile PWA**: A Progressive Web App accessible at `/mobile` offers offline capabilities and mobile-optimized features for inventory and pharmacy operations.

# External Dependencies

- **AI Provider**: OpenAI (via Replit AI Integrations)
- **PDF Generation**: `pdfkit`, `bwip-js`
- **Authentication**: `bcryptjs`, `jsonwebtoken`
- **SMS Integration**: Twilio