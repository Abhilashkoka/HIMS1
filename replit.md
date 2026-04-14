# Overview

This project is a pnpm monorepo for a TypeScript-based Hospital Information Management System (HIMS). It aims to automate and streamline hospital operations across Outpatient (OPD) and Inpatient (IPD) departments, digital prescriptions, lab/radiology reporting, appointment management, and extensive administrative functions. A key innovation is the integration of AI for clinical assistance, including diagnosis suggestions, summarization, drug interaction checks, and semantic search of patient data, ultimately enhancing patient care and operational efficiency.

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
The system employs a hybrid architecture with a React frontend, an Express API backend, and a dedicated Python FastAPI service for LLM inference and clinical AI. API consistency is maintained via a centralized OpenAPI specification and a generated React client, with AI requests proxied through Express.

## UI/UX and Design
The frontend features a Swiss minimalist design with a pastel color palette and clear sidebar navigation. A mobile Progressive Web App (PWA) offers offline capabilities and an optimized mobile user experience.

## Key Feature Specifications
- **Comprehensive Modules**: Includes Dashboard, Patient Management, OPD & IPD, Pathology LIS, Radiology, Operation Theater, Appointments, HR, Inventory, Pharmacy, and Settings.
- **Prescription System**: Supports digital and manual prescriptions with integrated test ordering.
- **Billing System**: Features auto-generated bills, payment tracking, invoice generation, and concession workflows, with a centralized policy enforcing all payment collection through the Billing module.
- **Government ID & Case System**: Integrates and validates `aadhaarNumber` and `abhaId`, including ABHA ID generation.
- **Pathology LIS**: Provides age/gender-adjusted reference ranges, delta checks, two-level authorization, QC Log, Critical Value Alerts, and PDF report generation.
- **Inventory Management**: Manages item masters, vendors, indents, purchase orders, stock ledger, transfers, issuance, returns, expiry tracking, and narcotic/controlled substance registers.
- **IPD Management**: Includes bed management and advance deposit management.
- **Authentication & Authorization**: JWT-based authentication with a 22-role RBAC system, branch scoping, and server-side session management.
- **Enterprise Multi-Branch Geography Hierarchy**: Managed through Settings > Organization tab with drill-down UI and CRUD endpoints.
- **Administration / Master Setup**: Dedicated `/admin` page for Organization Profile, Branch Management, User Management, and Department Master.
- **Pharmacy Module**: Encompasses drug database, interaction/allergy checking, dispensing workflow, OTC sales, billing, inventory, and specialized modules like Unit Dose Dispensing (UDD), Medication Reconciliation, and Pharmacovigilance.
- **Patient Insurance & TPA Management**: Handles patient insurance registration, policy verification, pre-authorization, cashless billing, and claim submission.
- **Fraud Detection & Audit Controls**: Automated fraud detection, manual reporting, alert investigation, immutable audit trails, and bill amendment controls.
- **Emergency Drug & Crash Cart Management**: Manages inventory, daily checks, and seal management for crash carts.
- **Fleet & Ambulance Management**: Comprehensive module covering vehicle, driver, crew management, emergency dispatch, inter-hospital transfers, patient/mortuary/admin transport, fuel management, maintenance, billing, and analytics.
- **Duty Roster Management**: Extensive system for roster planning, on-call management, staff self-service, attendance tracking, shift handover, labor law compliance, payroll integration, and intelligent roster optimization with Python FastAPI microservices.
- **OPD Module**: Manages the entire outpatient workflow from patient registration, appointment management, nurse assessment, doctor consultation, investigation tracking, pharmacy dispensing, to visit completion. Features AI services for SOAP note extraction, consent management, clinical decision support, grievance classification, procedure management, medical records, and prescription intelligence.
- **Procedure Master Catalog**: Comprehensive `procedure_master` table with CRUD management and integration into OPD procedure ordering.
- **Referral Management System**: Comprehensive referral partner network management with partner CRUD, incentive calculation, payment batch processing, partner health scoring, compliance audit trail, and AI integration for letter extraction, urgency detection, specialist matching, and no-show prediction. **Referral-Billing Integration**: referral_partner_id FK column on opd_appointments and patient_bills. OPD booking form includes referral partner typeahead selector (Step 4 Patient) with inline "Add New Referring Doctor" quick-registration form (doctor_gp type, requires name + phone, includes phone duplicate detection). Billing bill creation auto-detects referral partner from appointment/visit history; manual search and inline quick-add also available. Quick-add endpoint: POST /api/referral/partners/quick-add. Referral transactions auto-created on appointment booking and bill creation when partner selected.
- **Blood Bank Management**: Full lifecycle management from donor registration to transfusion, hemovigilance, and regulatory compliance.
- **Radiology Management**: Manages the entire radiology workflow from master setup, order management, scheduling, image acquisition, to radiologist reporting and delivery.

## Vision Analysis Service
Python FastAPI microservice providing local computer vision for wound analysis, document OCR, vital signs extraction, and ID scanning, ensuring privacy by processing locally.

## ML Prediction Service
Python FastAPI microservice running 10 local ML models for clinical/operational predictions such as readmission, noshow, length of stay, deterioration, revenue, fraud, wound healing, outbreak, churn, and demand forecasting. All predictions are local and support multi-tenancy.

# External Dependencies

- **AI Provider**: OpenAI (via Replit AI Integrations)
- **PDF Generation**: `pdfkit`, `bwip-js`
- **Authentication**: `bcryptjs`, `jsonwebtoken`
- **SMS Integration**: Twilio