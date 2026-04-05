# Workspace

## Overview

pnpm workspace monorepo using TypeScript. Hospital Information Management System (HIMS) with OPD and IPD modules, digital prescriptions, lab reports, appointments, and settings. Hybrid architecture with Node.js core backend and Python FastAPI AI microservice.

## Stack

- **Monorepo tool**: pnpm workspaces
- **Node.js version**: 24
- **Python version**: 3.12
- **Package manager**: pnpm (Node.js), pip (Python)
- **TypeScript version**: 5.9
- **Frontend**: React 19 + Vite, wouter routing, TanStack React Query, Recharts, shadcn/ui, Tailwind CSS
- **Core API**: Express 5 (Node.js) - HMIS logic, user management, hospital workflows
- **AI Microservice**: FastAPI (Python) - LLM inference, RAG pipelines, clinical AI
- **Database**: PostgreSQL + Drizzle ORM + pgvector extension
- **AI Provider**: OpenAI via Replit AI Integrations (no API key needed)
- **Validation**: Zod (`zod/v4`), `drizzle-zod`, Pydantic (Python)
- **API codegen**: Orval (from OpenAPI spec)
- **Build**: esbuild (CJS bundle)

## Architecture (Hybrid)

- `artifacts/hims` - React frontend (HIMS web app, previewPath: "/")
- `artifacts/api-server` - Express API server (port 8080) - core HMIS logic + AI proxy routes
- `artifacts/ai-service` - Python FastAPI AI microservice (port 8000) - LLM, RAG, embeddings
- `lib/api-spec` - OpenAPI spec + codegen config
- `lib/api-client-react` - Generated React Query hooks and Zod schemas
- `lib/db` - Drizzle ORM schema and database connection

### AI Service Communication
Express backend proxies AI requests to FastAPI:
- `POST /api/ai/diagnosis/suggest` - AI-powered diagnosis suggestions
- `POST /api/ai/summarize` - Clinical text summarization
- `POST /api/ai/medications/check-interactions` - Drug interaction checks
- `POST /api/ai/lab/interpret` - Lab result interpretation
- `POST /api/ai/embeddings/store` - Store patient data as vector embeddings
- `POST /api/ai/embeddings/search` - Semantic search across patient records
- `GET /api/ai-health` - AI service health check

## Frontend Pages

- **Dashboard** (`/`) - Stats cards (patients, OPD, beds, labs), OPD trends chart, Department Breakdown (merged OPD/IPD/Lab Tests with "View Pathology" link), Pathology Analytics section (Daily/Weekly/Monthly toggle): summary cards (samples received/revenue collected/QC pass rate/rejection rate), 7-day trend charts (samples, revenue, QC pass/fail), TAT compliance by department, most ordered tests, sample rejection reasons, lab volume donut chart, daily/weekly/monthly summary card. Recent activity feed (including tat_breach entries), live queue status
- **Patients** (`/patients`) - Patient list with search, add patient dialog
- **Patient Detail** (`/patients/:id`) - Patient overview with vitals, timeline, prescriptions, lab reports
- **OPD Queue** (`/opd`) - Queue management with waiting/active/appointments tabs, consultation workspace
- **Consultation** (`/opd/consultation/:queueId`) - Full consultation page with 11 tabs: Overview, Visits, Vitals, Lab Investigation, Medication (digital/manual prescriptions with Save & Print), Procedures/Operations, Charges & Billing (generate & print bills), Payments, Virtual Consultations, Treatment History, Timeline
- **Visit History** (`/opd/visits`) - All OPD visit records
- **Prescriptions** (`/opd/prescriptions`) - Digital prescription management
- **Pathology LIS** (`/pathology`) - Full Laboratory Information System with 10 tabs: Orders (create/view lab orders with patient/doctor/test selection), Samples (collection, accept/reject), Work Queue (department-wise color-coded dashboard with server-computed TAT status badges [ON TIME/AT RISK/BREACHED] based on priority-specific TAT config, technician assignment, priority STAT/urgent highlighting, department filter cards: Green=Biochemistry, Blue=Hematology, Yellow=Microbiology, Purple=Histopathology, Teal=Serology, Pink=Cytology, Indigo=Clinical Pathology, Orange=Immunology, Red=STAT/Urgent), Results (parameter-level entry with flags, approval workflow), Test Catalog (50 seeded tests grouped by 8 departments, add/deactivate), Billing (generate bills, mark paid), Reports (dispatch via print/email/SMS/WhatsApp), QC Log (quality control entries per test), TAT Report (summary cards, compliance %, breakdowns by test/technician/department, manual breach check button), Critical Alerts (acknowledge critical values)
- **Radiology** (`/radiology`) - Radiology test catalog (20 tests), reports management with status tracking
- **IPD Module** (`/ipd`) - Bed management grid (clickable beds), admissions list, admit/discharge
- **IPD Patient** (`/ipd/patient/:admissionId`) - Full IPD patient detail page with 14 tabs: Overview (extended patient info, conditional vitals chips, symptoms/findings, edit consultation form, prescriptions table with print, medication table, lab investigation with status badges, operations/procedures, charges summary, payment, timeline), Nurse Notes, Medication, Prescription, Consultant Register, Lab Investigation, Operations, Charges, Payments, Live Consultation, Bed History, Timeline, Treatment History, Vitals
- **Operation Theater** (`/operation-theater`) - OT room grid with availability, booking dialog, booking detail view with operation data entry form, bookings list
- **Appointments** (`/appointments`) - Schedule, complete, cancel appointments
- **Lab Reports** (`/lab-reports`) - Lab report list with status badges
- **Doctors** (`/doctors`) - Doctor directory
- **Settings** (`/settings`) - 12-tab configuration: Hospital, Schedule, Notifications, Display, Patients (MRN prefix, auto-generate, gov ID required), OPD (token prefix, max tokens, consultation fee, follow-up days, auto-assign), IPD (bed prefix, daily rate, max stay alert, discharge summary required), OT (surgery duration, pre-op checklist, consent form, post-op review), Pathology (report prefix, TAT, sample instructions, auto-notify), Radiology (report prefix, TAT, auto-notify), Appointments (duration, slot length, max per doctor, walk-ins, reminders), Billing (invoice prefix, tax rate, payment methods: cash/card/UPI/insurance)

## Prescription System

- **Shared components** at `artifacts/hims/src/components/prescriptions/`:
  - `PrescriptionDialog` — full prescription form (digital/manual), used in both OPD and IPD
  - `PrescriptionList` — card-based prescription display with inline medication tables and print buttons
  - `MedicationTable` — flattened medication view across all prescriptions
  - `PrescriptionPrintHandler` — `printPrescription(rx, opts)` utility for formatted print output
  - Barrel export via `index.ts`
- Digital and manual prescription types
- Medication table: category, name, dosage, frequency, duration, route, instructions
- **OPD/IPD to Pathology bridge**: When a prescription includes pathology tests, `POST /prescriptions` also creates a `pathOrdersTable` entry with linked `pathOrderTestsTable` entries (matched by test name to `pathTestMasterTable`). The entire flow runs in a single DB transaction. visitType is determined by presence of visitId (opd) or absence (ipd). Orders now carry `caseId` FK to `casesTable` for case-level tracking.
- **Visit/Case identification in Pathology**: Orders table shows "Visit / Case" column with colored badges (OPD=sky blue, IPD=violet, Emergency=red) and linked case number. Order detail dialog and New Order form also display/select visit type and case. Server validates that caseId belongs to the same patient before linking.
- Pathology and radiology test ordering (checkboxes from test catalogs)
- Notification roles: Admin, Accountant, Doctor, Pharmacist, Pathologist, Radiologist, Receptionist, Nurse
- Header/footer notes, diagnosis, surgery recommendations
- Save & Print with formatted print layout (XSS-safe HTML escaping)
- Creating a prescription with pathology/radiology tests auto-creates lab_reports entries
- **Lab Report Sync**: `syncLabReportStatus()` in `pathology.ts` syncs pathology order status changes back to `lab_reports` table. On sample collection updates status to "processing"; on result approval/PDF generation updates to "completed" with formatted results, normal ranges, and PDF URL in remarks. State-guarded: only transitions pending->processing or pending/processing->completed to avoid overwriting unrelated records. Matched by patientId + testName + testCategory="pathology" + valid prior state.
- **IPD/OPD Lab Investigation tabs**: Both show rich lab report cards with status badges (emerald=completed, blue=processing, amber=pending), category badges, results display, reference ranges, remarks, and "Print Report" button for completed tests with PDF reports

## Billing System

- Bills table with auto-generated bill numbers (BILL-00001)
- Bill items stored as JSONB (description, category, quantity, unitPrice, amount)
- Payment status tracking (pending, partial, paid)
- Generate & Print Bill from consultation charges tab
- Print-friendly invoice layout

## Government ID & Case System

- **Government IDs**: `aadhaarNumber` (12-digit, regex-validated `^\d{12}$`) and `abhaId` (max 30 chars) on patients table
  - Server-side validation rejects invalid Aadhaar in both create and update
  - Displayed in Patient Detail header + Details tab, OPD Consultation sidebar, IPD Patient sidebar
  - Input fields in Quick Patient Registration form (Appointments page) with digit-only masking
- **Case System**: `cases` table with sequential `CASE-00001` numbers via PostgreSQL `case_number_seq` sequence
  - Cases auto-created when adding patient to OPD queue (type: "opd") or creating IPD admission (type: "ipd")
  - `caseId` FK on `opd_queue`, `opd_visits`, `ipd_admissions`, `prescriptions`
  - Case ID displayed in OPD Queue detail panel, Consultation header, IPD Patient header
  - API routes: `GET/POST /api/cases`, `GET/PATCH /api/cases/:id`

## Operation Theater Module

- **OT Rooms** (`/operation-theater`): 5 pre-seeded rooms (General Surgery, Orthopedic, Ophthalmology, ENT, Emergency)
  - Room status: available, blocked, maintenance
  - Grid display with color-coded status badges
  - Click available room to book, click blocked room to view booking
- **OT Bookings**: Full surgical booking lifecycle
  - Booking form: operation category, name, type, description, date, patient, doctor, assistants, anesthetist, OT technician/assistant
  - Status flow: scheduled -> in_progress -> completed/cancelled
  - Operation data entry form (during/after): result, IOL details (name, model, type, batch, axial length, A constant, power, dioptor, AC/PC), equipment (serial no, manufacturer, supplier, MFG/expiry dates, purchase price, MRP, invoice no), start/end times
  - Room auto-blocks on booking, auto-releases on completion/cancellation (with active booking check)
  - API routes: `GET/POST /api/ot/rooms`, `GET/PATCH /api/ot/rooms/:id`, `GET/POST /api/ot/bookings`, `GET/PATCH /api/ot/bookings/:id`

## Pathology LIS - Result Entry & QC

- **Reference Ranges**: `path_reference_ranges` table with age/gender-adjusted ranges (lowCritical, low, high, highCritical, deltaThresholdPct). 42 seeded ranges for CBC, LFT, KFT, Thyroid, Lipid Panel, Electrolytes, Blood Sugar, Troponin
- **Auto-Flagging**: Server-side auto-flag computation from reference ranges + patient demographics (age from DOB, gender). Flags: Normal, Low (L), High (H), Critical Low (C), Critical High (C). Client-side real-time preview during entry
- **Delta Check**: GET /pathology/results/:testId/delta-check?patientId=X returns previous values + threshold percentage for delta comparison
- **Two-Level Authorization**: Pending (tech enters) -> Submit (tech submits) -> Approve (pathologist approves) or Reject (pathologist rejects with reason) -> Re-run (creates new linked result)
- **QC Log Enhanced**: batchId, controlLevel (Level 1/2/3), parameter, expectedMean, expectedSd fields. Server-side Westgard 2SD auto pass/fail computation
- **Critical Value Alerts**: Auto-triggered on critical_low/critical_high/LL/HH flags during submit or approve. Stores orderId, patientId, patientName, testName, parameter, criticalValue, unit, flag, normalRange, doctorName, smsStatus, smsPatientPhone, smsDoctorPhone. Idempotent (checks for existing alert). Dashboard shows real-time popup banners with 30s polling. Pathology Alerts tab shows rich card layout for unacknowledged + table for acknowledged. SMS integration ready (smsStatus="not_configured" until Twilio secrets added: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER)
- **PDF Report Generation**: Auto-generated on pathologist approval (when all parameters of a test are approved). Uses pdfkit + bwip-js for barcode. Report format: lab header (MedCore Hospital, NABL MC-1234), patient details box, results table with color-coded flags, pathologist signature placeholder, Code128 barcode of sample/order number. Template auto-detection: CBC, LFT, KFT, Lipid Profile, Thyroid, Urine Routine, Culture Report, General. PDFs stored in /reports/ directory, served via GET /api/pathology/reports/pdf/:filename. Regenerate via POST /pathology/reports/:id/regenerate. Frontend Reports tab shows View PDF / Download / Regenerate buttons
- **API Routes**: GET /pathology/reference-ranges, PATCH /pathology/results/:id/submit, PATCH /pathology/results/:id/approve, PATCH /pathology/results/:id/reject, POST /pathology/results/:id/rerun, GET /pathology/results/:testId/delta-check, GET /dashboard/critical-alerts, POST /pathology/reports/:id/regenerate

## Database Schema

32 tables: patients, departments, doctors, cases, opd_queue, opd_visits, prescriptions, lab_reports, wards, beds, ipd_admissions, appointments, vitals, settings, activity_log, pathology_tests, radiology_tests, bills, ot_rooms, ot_bookings, patient_embeddings (pgvector), path_test_master (20 seeded tests), path_orders, path_order_tests, path_samples, path_results, path_reference_ranges, path_billing, path_reports, path_qc_log, path_critical_alerts, path_sample_events, path_tat_config

## Key Commands

- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- `pnpm --filter @workspace/api-server run dev` — run API server locally

## Design

Swiss minimalist design with pastel color palette (blue, green, lemon, pink). Clean sidebar navigation with grouped OPD and IPD sub-items.

See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details.
