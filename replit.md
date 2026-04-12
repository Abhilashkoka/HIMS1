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
- **Enterprise Multi-Branch Geography Hierarchy**: Full hierarchy: geo_continents -> geo_countries -> geo_states -> geo_cities -> auth_branches (with city_id FK). Managed through Settings > Organization tab with drill-down UI. CRUD endpoints at /api/admin/geo/{continents|countries|states|cities}. Pre-seeded with 7 continents, 10 countries, 10 Indian states, 14 cities.
- **Administration / Master Setup**: Dedicated `/admin` page for Organization Profile, Branch Management, User Management, and Department Master.
- **Pharmacy Module**: Encompasses drug database, interaction/allergy checking, dispensing workflow, OTC sales, billing, inventory, and specialized modules like Unit Dose Dispensing (UDD), Medication Reconciliation, and Pharmacovigilance.
- **Patient Insurance & TPA Management**: Handles patient insurance registration, policy verification, pre-authorization, cashless billing, and claim submission.
- **Fraud Detection & Audit Controls**: Automated fraud detection, manual reporting, alert investigation, immutable audit trails, and bill amendment controls.
- **Emergency Drug & Crash Cart Management**: Manages inventory, daily checks, and seal management for crash carts.
- **Fleet & Ambulance Management**: Comprehensive module covering vehicle, driver, crew management, emergency dispatch, inter-hospital transfers, patient/mortuary/admin transport, fuel management, maintenance, billing, and analytics. It includes a 25-table database schema and role-based access control for fleet-specific roles.
- **Duty Roster Management**: Extensive system for roster planning, on-call management, staff self-service, attendance tracking, shift handover, labor law compliance, payroll integration, and intelligent roster optimization with Python FastAPI microservices. Includes fatigue scoring, locum staff management, and emergency staffing plans.
- **Centralized Billing Policy**: All payment collection across the system (OPD, Radiology, IPD, etc.) is handled exclusively through the Billing module (/billing). Other modules show read-only billing summaries and payment history but redirect to the Billing module for actual payment collection. OPD visits follow: Registration -> Billing Counter (payment at /billing) -> Nurse Triage -> Doctor -> Discharge. Backend enforces payment gate (HTTP 402) before nurse assessment or consultation. When payments are collected in the Billing module for bills linked to OPD visits (via visit_id), the billing-engine automatically syncs: inserts opd_visit_payments, recalculates opd_visits.total_paid/billing_status, and promotes visit_status from registered_unpaid to registered_paid when fully paid. Investigation/Procedure Billing: When doctors order investigations or procedures with estimated_cost, billing items are auto-created in opd_billing_items. Backend payment gate (HTTP 402) blocks advancing investigation/procedure status until payment_status='paid'. Billing engine syncs payment_status to opd_investigation_orders and opd_procedures when visit bill is fully paid. Frontend shows payment badges, disables advance buttons for unpaid items, and shows "Go to Billing" links.
- **OPD Module (Stages 1-10)**: Stage 1 - Patient Master & Registration with UHID auto-generation, duplicate detection, 4-tab form. Stage 2 - Appointment Management with doctor schedules, transactional booking, token numbers. Stage 3 - OPD Visit/Billing Gate with visit registration, billing items, billing gate enforcement (payment collected via Billing module). Stage 4 - Nurse Assessment with full vitals, anthropometry (auto-BMI), triage classification, clinical notes. Stage 5 - MedASR AI Service for SOAP note extraction from transcripts with live voice recording (Web Speech API) and AI auto-fill of SOAP notes, prescriptions, investigations, diagnosis codes, and follow-up details. Stage 6 - Doctor Consultation with SOAP notes, prescriptions, investigations, ICD-10 codes. Stage 7 - Investigation Tracking with multi-test ordering, status pipeline (ordered -> sample_collected -> in_progress -> completed), result entry, auto-advance to investigations_pending. Stage 8 - Pharmacy Dispensing with prescription sync from consultation, individual/batch dispensing, auto-advance to prescription_collected. Stage 9 - Visit Completion with discharge summary (final diagnosis, advice, follow-up scheduling), pending-item validation with force-complete option. Stage 10 - OPD Dashboard with real-time stats (visits by status, revenue, pending investigations/prescriptions), visit pipeline visualization, 7-day trend chart, doctor utilization table, wait time analysis. Tables: opd_appointments, doctor_opd_schedules, doctor_leaves_blocks, opd_visits, opd_billing_items, opd_visit_payments, opd_nurse_assessments, opd_consultations, opd_investigation_orders, opd_prescription_items, opd_discharge_summaries. Routes: /api/opd/patients/*, /api/opd/appointments/*, /api/opd/visits/*, /api/opd/medasr/*, /api/opd/dashboard.
- **OPD Module (Stages 8-14 AI)**: Stage 8 - Unified AI Service with /ai/query endpoint, task routing (diagnosis_assist, soap_note, consent_generate, drug_analysis, grievance_classify, etc.), ai_interaction_log table, asyncpg logging, proxy routes in api-server. Stage 9 - AI Consent Management with consent_form_templates, patient_consents tables, AI-generated informed consent, multilingual support (en/te/hi), comprehension checks, compliance reporting. Stage 10 - AI Clinical Decision Support (CDSS) with clinical_protocols, protocol_adherence_log, risk_scores tables, automated NEWS/qSOFA scoring, AI differential diagnosis, protocol matching, risk alerts. Stage 11 - Grievance & Satisfaction with grievances (AI-classified severity/category/sentiment), satisfaction_surveys (5-dimension scoring), SLA tracking, dashboard analytics. Stage 12 - Procedure Management with opd_procedures, procedure_rooms tables, AI safety checks, AI procedure note generation, room status tracking. Stage 13 - Medical Records with opd_soap_notes (AI SOAP generation from visit data), mlc_records (medicolegal case workflow with AI report generation, police notification tracking, doctor signing). Stage 14 - Prescription Intelligence with prescription_templates, medication_adherence, antibiotic_stewardship_log tables, AI drug interaction/contraindication/allergy checking, prescription templates with usage tracking, antibiotic stewardship reporting. All new tabs integrated into OPDModule.tsx via lazy loading. Frontend pages: OPDConsent.tsx, OPDCDSS.tsx, OPDGrievance.tsx, OPDProcedures.tsx, OPDMedicalRecords.tsx, OPDPrescriptionAI.tsx. Backend routes: opd-consent.ts, opd-cdss.ts, opd-grievance.ts, opd-procedures.ts, opd-soap-mlc.ts, opd-prescription-ai.ts.
- **Blood Bank Management**: Full lifecycle management from donor registration to transfusion, hemovigilance, and regulatory compliance, with 39 tabs and 33 database tables.
- **Radiology Management**: Manages the entire radiology workflow from master setup, walk-in registration, order management, scheduling, check-in, image acquisition, to radiologist reporting, report delivery, and IPD workflows. Includes features like radiation dose recording, critical finding notifications, multi-channel report dispatch, and portable study requests.

# External Dependencies

- **AI Provider**: OpenAI (via Replit AI Integrations)
- **PDF Generation**: `pdfkit`, `bwip-js`
- **Authentication**: `bcryptjs`, `jsonwebtoken`
- **SMS Integration**: Twilio