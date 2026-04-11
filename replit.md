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
- **Billing System**: Features auto-generated bills, payment tracking, invoice generation, and concession workflows.
- **Government ID & Case System**: Integrates and validates `aadhaarNumber` and `abhaId`, including ABHA ID generation.
- **Pathology LIS**: Provides age/gender-adjusted reference ranges, delta checks, two-level authorization, QC Log, Critical Value Alerts, and PDF report generation.
- **Inventory Management**: Manages item masters, vendors, indents, purchase orders, stock ledger, transfers, issuance, returns, expiry tracking, and narcotic/controlled substance registers.
- **IPD Management**: Includes bed management and advance deposit management.
- **Authentication & Authorization**: JWT-based authentication with a 22-role RBAC system, branch scoping, and server-side session management.
- **Administration / Master Setup**: Dedicated `/admin` page for Organization Profile, Branch Management, User Management, and Department Master.
- **Pharmacy Module**: Encompasses drug database, interaction/allergy checking, dispensing workflow, OTC sales, billing, inventory, and specialized modules like Unit Dose Dispensing (UDD), Medication Reconciliation, and Pharmacovigilance.
- **Patient Insurance & TPA Management**: Handles patient insurance registration, policy verification, pre-authorization, cashless billing, and claim submission.
- **Fraud Detection & Audit Controls**: Automated fraud detection, manual reporting, alert investigation, immutable audit trails, and bill amendment controls.
- **Emergency Drug & Crash Cart Management**: Manages inventory, daily checks, and seal management for crash carts.
- **Fleet & Ambulance Management**: Comprehensive module covering vehicle, driver, crew management, emergency dispatch, inter-hospital transfers, patient/mortuary/admin transport, fuel management, maintenance, billing, and analytics. It includes a 25-table database schema and role-based access control for fleet-specific roles.
- **Duty Roster Management**: Extensive system for roster planning, on-call management, staff self-service, attendance tracking, shift handover, labor law compliance, payroll integration, and intelligent roster optimization with Python FastAPI microservices. Includes fatigue scoring, locum staff management, and emergency staffing plans.
- **OPD Module (Stages 1-6)**: Stage 1 - Patient Master & Registration with UHID auto-generation, duplicate detection, 4-tab form. Stage 2 - Appointment Management with doctor schedules, transactional booking (APT/YYYY/BRANCH/NNNNNNN), token numbers. Stage 3 - OPD Visit/Billing Gate with visit registration, billing items, payment collection, billing gate enforcement. Stage 4 - Nurse Assessment with full vitals (BP, pulse, temp, SpO2, resp rate, blood sugar, pain score), anthropometry (height, weight, auto-BMI), triage classification, clinical notes; auto-advances visit to nurse_assessed. Stage 5 - MedASR AI Service integrated into existing AI microservice (/medasr/transcribe, /medasr/summarize-consultation), proxied through API server (/api/opd/medasr/summarize), supports SOAP note extraction from consultation transcripts. Stage 6 - Doctor Consultation with SOAP note editor, prescription builder (JSONB: drug, dosage, frequency, duration, route), investigation ordering, ICD-10 diagnosis codes, follow-up scheduling, AI transcript summarization; auto-advances visit through in_consultation -> consultation_complete. Tables: opd_appointments, doctor_opd_schedules, doctor_leaves_blocks, opd_visits, opd_billing_items, opd_visit_payments, opd_nurse_assessments, opd_consultations. Routes: /api/opd/patients/*, /api/opd/appointments/*, /api/opd/visits/*, /api/opd/medasr/*.
- **Blood Bank Management**: Full lifecycle management from donor registration to transfusion, hemovigilance, and regulatory compliance, with 39 tabs and 33 database tables.
- **Radiology Management**: Manages the entire radiology workflow from master setup, walk-in registration, order management, scheduling, check-in, image acquisition, to radiologist reporting, report delivery, and IPD workflows. Includes features like radiation dose recording, critical finding notifications, multi-channel report dispatch, and portable study requests.

# External Dependencies

- **AI Provider**: OpenAI (via Replit AI Integrations)
- **PDF Generation**: `pdfkit`, `bwip-js`
- **Authentication**: `bcryptjs`, `jsonwebtoken`
- **SMS Integration**: Twilio