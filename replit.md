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
The system uses a hybrid architecture comprising a React frontend, an Express API backend, and a Python FastAPI service for LLM inference and clinical AI. A centralized OpenAPI specification and generated React client ensure API consistency. AI-related requests are proxied from the Express backend to the FastAPI microservice.

## UI/UX and Design
The frontend employs a Swiss minimalist design with a pastel color palette and clean sidebar navigation, focusing on clarity and ease of use. A mobile PWA is available at `/mobile` for offline capabilities and mobile-optimized features.

## Key Feature Specifications
- **Comprehensive Modules**: Dashboard, Patient Management, OPD & IPD, Pathology LIS, Radiology, Operation Theater, Appointments, and Settings.
- **Prescription System**: Digital/manual prescriptions with integrated test ordering.
- **Billing System**: Auto-generated bills with JSONB items, payment tracking, and invoice generation.
- **Government ID & Case System**: Integrates `aadhaarNumber` and `abhaId`, manages cases with sequential numbering. ABHA ID generation via ABDM flow with mock/sandbox/production modes. Aadhaar validation uses Verhoeff checksum.
- **Pathology LIS**: Features age/gender-adjusted reference ranges, delta checks, two-level authorization, QC Log, Critical Value Alerts, and PDF report generation.
- **Human Resources Module**: Covers Employee Master, Attendance, Leave, Payroll, Duty Roster, Recruitment, Training, Compliance, Separation, Analytics, and Performance Appraisal.
- **Inventory Management System**: Manages Item Master, Vendors, Indents/Purchase Requisitions, Purchase Orders, GRN, Stock Ledger & Balance, Transfers, Issuance, Returns, Expiry Tracking, Disposal, barcode/QR scanning, physical stock count, rate contract, tender management, asset/equipment inventory, consignment stock, drug license/narcotic register, cold chain tracking, demand forecasting, and budget control. Includes an NDPS Act-compliant Narcotic & Controlled Substance Register.
- **IPD Bed Management**: Hierarchical organization of beds by Block → Floor → Ward with patient and doctor information.
- **Authentication & Authorization**: JWT-based authentication, a 9-role RBAC system, branch scoping, and server-side session management.
- **Administration / Master Setup**: Dedicated `/admin` page for Organization Profile, Branch Management, User Management, and Department Master.
- **Pharmacy Module**: Full drug database, drug interaction/allergy checking, rack location management, dispensing workflow, OTC Sales / POS Counter, Billing & Insurance, Returns & Refund Management, Pharmacy Inventory Management, Patient Counselling & Medication Adherence, and a Reporting & Compliance Dashboard.
- **Unit Dose Dispensing (UDD) Module**: Inpatient pharmacy UDD workflow with medication order management, auto-generated administration schedules, cart fill workflow with two-pharmacist verification, electronic MAR, PRN request workflow, reconciliation views, and ward pharmacy dashboard.
- **Multidose Vial & Opened Package Tracking**: Tracks opened multidose vials from opening through discard with auto-calculated beyond-use dates (BUD). Features include vial registration, active vials dashboard, usage logging, opened package tracking for non-drug items, BUD expiry alerts, and reports.
- **Medication Reconciliation Module**: NABH-compliant medication reconciliation for admission, transfer, and discharge workflows. Features: Best Possible Medication History (BPMH) entry, side-by-side comparison, auto-detection of discrepancies, pharmacist review and doctor sign-off, discharge medication list generation, and print-ready patient medication instruction card.
- **Formulary Committee & Revision Workflow**: Manages committee, meeting scheduling, agenda building, minutes editor, approval workflow, drug addition/removal request workflow with clinical justification and NLEM/WHO alignment, pharmacist review, committee queue, vote/decision recording, and implementation tracking.
- **Pharmacovigilance & Drug Quality Module**: Drug quality complaint management, PvPI-format ADR reporting with Naranjo Algorithm auto-scoring, three-tier regulatory reporting, safety signal detection, and comprehensive reporting.
- **Buffer Stock & Critical Drug Compliance**: Critical drug list management with criticality reasons and configurable buffer days. Real-time buffer compliance monitoring with traffic-light DoH gauges and escalation protocol. Monthly buffer stock assessments.
- **IV Admixture & Compounding Module**: Sterile compounding, TPN, chemotherapy preparation, and quality control. Supports various order types, formulation templates, clean room management, environmental monitoring, PPE verification, cytotoxic waste disposal, and spill incident management.
- **LASA Drug Management**: Look-Alike Sound-Alike (LASA) drug safety module with seeded pairs, TALL MAN lettering, risk-based dispensing alerts, incident reporting, and compliance reports.
- **High-Alert Drug Management**: ISMP/NABH-compliant program with drug master list, mandatory double-check workflow, manager override, daily storage compliance checklist, and dispense log.
- **Adverse Drug Event & Medication Error Reporting**: Patient safety incident management with medication error reporting, ADE reporting (Naranjo Scale auto-scoring), PvPI reporting, RCA investigations, and CAPA tracking.
- **ABDM & e-Prescription Integration**: ABHA ID patient linking with format verification (XX-XXXX-XXXX-XXXX), link/revoke/reactivate workflow, consent management. e-Prescription import from 4 sources (ABDM, DigiLocker, Telemedicine, Manual Upload) with receive/verify/link-to-prescription/reject workflow. FHIR MedicationRequest parser (Bundle and single resource). Telemedicine prescription handling with Schedule X restriction awareness. Consent artefact management with ABDM health information types (Prescription, DiagnosticReport, OPConsultation, DischargeSummary, ImmunizationRecord, HealthDocumentRecord, WellnessRecord), grant/deny/revoke lifecycle. Reports: ABDM adoption metrics, e-Rx source breakdown with verification rates, telemedicine compliance log with HPR ID tracking. Tables: `abdm_patient_links`, `eprescriptions_received`, `consent_artefacts`. File: `pharmacy-abdm.ts`, UI: `PharmacyAbdm.tsx` with 5 sub-tabs (Dashboard, ABHA Links, e-Prescriptions, Consent Management, Reports). Integrated as "ABDM & e-Rx" tab in Pharmacy module.
- **Patient Insurance Registration & Policy Verification**: Standalone module at `/patient-insurance` for patient-level insurance profile management. 5 sub-tabs: Dashboard (summary cards, recent eligibility checks), Register Insurance (patient search, dynamic form per insurance type -- TPA/Direct Insurer/Government Scheme/Corporate/Self Pay, policy details, sum insured, room entitlement, co-pay, PED conditions), Eligibility Verification (manual/portal/API verification modes, TPA policy API verification, PMJAY beneficiary verification, eligibility checklist with policy validity/network hospital/balance/room/PED checks), Admission Linking (link insurance profile to IPD admission, room upgrade detection with daily patient-payable calculation, rate card selection, pre-auth flag), Profile History (all insurance profiles across visits per patient). 3 DB tables: `patient_insurance_profiles`, `insurance_eligibility_checks`, `admission_insurance_links`. Backend: `patient-insurance.ts` with `requireAuth`. UI: `PatientInsurance.tsx`. Sidebar icon: ShieldCheck.
- **TPA / Insurance Management**: Standalone module at `/tpa-insurance` for managing Third Party Administrators and insurance operations. 9 sub-tabs: Dashboard (summary cards, expiring empanelments), TPA Master (CRUD with contacts management, empanelment tracking), Rate Cards (tariff management with procedure rates, ICD-10 codes, inclusion flags), Exclusions (item/category/diagnosis exclusion rules), Sub-Limits (benefit type limits per day/per illness/per policy), Co-Pay Rules (fixed percent/slab-based co-payment), Govt Schemes (PMJAY/CGHS/ESIS/state scheme management), Corporates (corporate accounts with employee rosters, credit limits, outstanding tracking), Rate Comparison (cross-TPA procedure rate comparison). 11 DB tables: `insurance_companies`, `tpa_master`, `tpa_contacts`, `tariff_rate_cards`, `tariff_procedure_rates`, `tpa_exclusion_rules`, `tpa_sublimit_rules`, `copay_rules`, `government_schemes`, `corporate_accounts`, `corporate_employees`. Backend: `tpa-insurance.ts` with `requireAuth` middleware. UI: `TpaInsurance.tsx`. Sidebar icon: FileCheck.
- **Cashless Billing Engine**: Comprehensive insurance billing module at `/cashless-billing` for auto-calculating TPA bills during IPD admissions. Features: live insurance bill view with real-time charge posting, auto-classification of charges against TPA exclusion rules/package rates/room-rent sub-limits/co-pay rules, package billing groups with collapsed/expandable line items, room-rent sub-limit management with cumulative upgrade tracking and alerts, CGHS rate schedule compliance checking with mismatch highlighting, PMJAY/Ayushman billing with no-balance-billing enforcement, interim and final bill generation, bill revision flow with version tracking and change logs, color-coded split summary panel (TPA Payable / Patient Payable / Co-Pay / Excluded / Room Upgrade), non-payable items list with dispute management, bill comparison view (approved vs billed vs settled). 4 DB tables: `insurance_bills`, `insurance_bill_items`, `package_billing_groups`, `bill_non_payables`. Sequence: `insurance_bill_number_seq`. Status workflow: draft → generated → submitted → queried → approved → settled. Schema: `cashless-billing.ts`. Backend: `cashless-billing.ts`. UI: `CashlessBilling.tsx` with 6 sub-tabs. Sidebar icon: Receipt.
- **Emergency Drug & Crash Cart Management**: Crash cart inventory, daily checks, seal management, and compliance tracking with auto-triggered replenishment.
- **Mobile PWA**: A Progressive Web App accessible at `/mobile` offers offline capabilities and mobile-optimized features for inventory and pharmacy operations.

# External Dependencies

- **AI Provider**: OpenAI (via Replit AI Integrations)
- **PDF Generation**: `pdfkit`, `bwip-js`
- **Authentication**: `bcryptjs`, `jsonwebtoken`
- **SMS Integration**: Twilio