# Overview

This project is a pnpm workspace monorepo implementing a comprehensive Hospital Information Management System (HIMS) using TypeScript. It integrates OPD (Outpatient Department) and IPD (Inpatient Department) modules, supports digital prescriptions, manages lab and radiology reports, handles appointments, and provides extensive administrative settings. The system aims to streamline hospital operations, improve patient care, and introduce AI-driven clinical assistance.

Key capabilities include:
- Patient and visit management
- Digital prescription and medication management
- Full-fledged Laboratory Information System (LIS) with result entry, QC, and critical alert management
- Radiology module
- IPD management including bed allocation and patient care
- Operation Theater booking and management
- AI-powered features for diagnosis suggestions, summarization, drug interaction checks, and lab interpretation
- Robust billing system
- Integration of government IDs and a case management system.

The project utilizes a hybrid architecture with a Node.js Express backend for core HIMS logic and a Python FastAPI AI microservice for advanced AI functionalities. Data is persisted in PostgreSQL with Drizzle ORM and `pgvector` for vector embeddings. The frontend is built with React 19, Vite, and Tailwind CSS, following a Swiss minimalist design with a pastel color palette.

# User Preferences

I prefer detailed explanations.
I want iterative development.
Ask before making major changes.

# System Architecture

## Core Technologies
- **Monorepo**: pnpm workspaces
- **Backend**: Node.js (Express 5) for core HIMS API, Python (FastAPI) for AI microservices
- **Frontend**: React 19 + Vite, wouter for routing, TanStack React Query, Recharts, shadcn/ui, Tailwind CSS
- **Database**: PostgreSQL with Drizzle ORM and pgvector extension
- **TypeScript**: Version 5.9 for type safety across Node.js and React components
- **Validation**: Zod for Node.js, Pydantic for Python
- **API Codegen**: Orval for generating React Query hooks and Zod schemas from OpenAPI spec

## Hybrid Architecture Components
- `artifacts/hims`: React frontend application.
- `artifacts/api-server`: Express API server hosting core HIMS logic and acting as a proxy for AI requests.
- `artifacts/ai-service`: Python FastAPI microservice dedicated to LLM inference, RAG pipelines, and clinical AI functionalities.
- `lib/api-spec`: Centralized OpenAPI specification for API definition.
- `lib/api-client-react`: Generated React Query hooks and Zod schemas for frontend-backend communication.
- `lib/db`: Drizzle ORM schema and database connection management.

## AI Service Communication
The Express backend proxies AI-related requests to the FastAPI microservice for:
- AI-powered diagnosis suggestions
- Clinical text summarization
- Drug interaction checks
- Lab result interpretation
- Storage and semantic search of patient data via vector embeddings.

## UI/UX and Design
The frontend adopts a Swiss minimalist design with a pastel color palette (blue, green, lemon, pink). It features clean sidebar navigation with grouped items for OPD and IPD modules.

## Key Feature Specifications

### Frontend Pages
The system includes comprehensive modules for:
- **Dashboard**: Overview of key hospital metrics, pathology analytics, recent activity, and live queue status.
- **Patient Management**: Patient lists, detailed patient profiles with vitals, timelines, prescriptions, and lab reports.
- **OPD & IPD**: Queue management, consultation workspaces, visit history, prescription management, bed management, admission/discharge processes, and detailed IPD patient views.
- **Pathology LIS**: Complete workflow from order creation and sample management to result entry (with auto-flagging and delta checks), QC, approval workflows (two-level authorization), TAT reporting, and critical value alerts. Includes PDF report generation.
- **Radiology**: Test catalog and report management.
- **Operation Theater**: Room management, booking lifecycle, and detailed operation data entry.
- **Appointments**: Scheduling, completion, and cancellation.
- **Settings**: Extensive configuration options for hospital, schedules, notifications, patient management, OPD, IPD, OT, pathology, radiology, and billing.

### Prescription System
- Supports both digital and manual prescription types with detailed medication tables.
- Integrates pathology and radiology test ordering directly from prescriptions, automatically creating lab_reports entries.
- Features formatted print layouts and notification roles for various hospital staff.

### Billing System
- Manages auto-generated bills with detailed JSONB bill items.
- Tracks payment statuses (pending, partial, paid).
- Supports generation and printing of invoices from consultation charges.

### Government ID & Case System
- Integrates `aadhaarNumber` and `abhaId` with server-side validation.
- Implements a `cases` table for sequential case numbering, automatically creating cases for OPD queue entries and IPD admissions.

### Pathology LIS - Result Entry & QC
- Features age/gender-adjusted reference ranges with server-side auto-flagging (Normal, Low, High, Critical Low/High).
- `clientComputeFlag()` uses `parseNormalRangeString()` as fallback when no DB reference range entry exists, supporting "X-Y", "<X", ">X" formats.
- Implements delta checks against previous patient values.
- Utilizes a two-level authorization workflow for result approval.
- Enhanced QC Log with batching, control levels, and Westgard 2SD auto pass/fail computation.
- Critical Value Alerts trigger real-time popups and notifications.
- Auto-generates PDF reports upon pathologist approval, including lab headers, patient details, results, and barcodes.
- Build copies pdfkit `.afm` font files to `dist/data/` for bundled runtime compatibility.

### Lab Report Sync (Pathology -> IPD/OPD)
- `syncLabReportStatus()` syncs pathology results to `lab_reports` table for IPD/OPD visibility.
- Matches by `patientId` + `testName` + `testCategory="pathology"` + `validPriorStates`.
- State transitions: `pending` -> `processing` (on sample collection or result submit), `processing` -> `completed` (on all results approved via `autoGenerateReport`).
- `autoGenerateReport` fires when ALL non-rejected results for a sampleId+testId are approved. Rejected results are excluded from PDF content, flag computation, and sync payload.
- PDF generation failures are caught separately; lab report sync to "completed" still fires even without PDF.
- IPD/OPD Lab Investigation tabs show rich cards with status badges (emerald=completed, blue=processing, amber=pending), results, reference ranges, and "Print Report" button for completed tests.
- Work Queue uses composite key `${item.id}-${item.department}-${idx}` to prevent React duplicate key issues.

### Human Resources Module
Full HR management system with 8 sub-modules:
- **Employee Master**: Employee directory with auto-generated codes (EMP-XXXXX), 16 employment types, department/designation assignment, salary, identity documents (Aadhaar/PAN), and bank details.
- **Attendance & Biometrics**: Comprehensive attendance module with 4 views: (1) Real-time Dashboard with 6 KPI cards, attendance status/source pie charts, device status panel, 7-day trend line chart, shift-wise bar chart, department-wise stacked bar chart; (2) Shift-wise Tracking with collapsible shift cards showing per-employee check-in/out, department, source, overtime; (3) Biometric Logs viewer with device filter, showing punch time/type/device/location/verification mode/temperature/processed status; (4) Device Management for registering/syncing biometric devices (fingerprint/face/iris/RFID) with IP, serial number, location, department, online/offline status. Tables: `hr_biometric_devices` (6 seeded), `hr_biometric_logs`. API: `/hr/attendance-dashboard`, `/hr/attendance-by-shift`, `/hr/biometric-devices`, `/hr/biometric-logs`.
- **Leave Management**: Leave application workflow with 7 leave types (CL/EL/SL/ML/PL/CO/LWP), approval/rejection actions.
- **Payroll**: Monthly payroll batch processing with auto-computed payslips (basic + HRA 40% + conveyance + medical; deductions: PF 12%, ESI 0.75%, PT, TDS). Idempotent processing guards.
- **Duty Roster**: Shift-based duty assignments with 4 predefined shifts (Morning/General/Evening/Night).
- **Recruitment**: Job posting and applicant tracking with stage progression (applied -> shortlisted -> interviewed -> selected/rejected).
- **Training & Certifications**: Training program management, employee certifications with expiry alerts (90-day warning).
- **Compliance**: Statutory compliance tracking (ESIC, PF, TDS, Professional Tax, Labor Law, POSH, etc.) with status management.
- **Separation / Exit Management**: Full resignation workflow with 5-step status pipeline (initiated -> approved -> clearance -> fnf -> completed). Auto-generates 12 clearance checklist items across 6 departments (IT, Finance, HR, Admin, Library, Reporting Manager). Full & Final settlement with earnings (salary, leave encashment, bonus, gratuity) and deductions (PF, tax, notice recovery). Completing separation auto-marks employee as inactive.

- **Analytics & Reports**: Management dashboard with KPI cards (headcount, attrition rate, payroll cost, pending leaves, open positions, compliance %) and 7 chart sections: headcount by department/type/gender, monthly joining vs attrition trends, separation breakdown, payroll cost analysis (area charts + summary table), leave utilization, compliance MIS with overdue alerts, training & recruitment pipeline. Uses Recharts.
- **Performance Appraisal**: Full appraisal lifecycle with cycle management (annual/half-yearly/quarterly/probation), KRA tracking with weightage and targets, 4-step workflow (pending -> self-assessed -> peer-reviewed -> completed). Self-assessment with rating & comments, peer review with reviewer selection, HOD sign-off with final rating & recommendation (promotion/increment/retention/PIP/no-change). Bulk appraisal creation for all active employees. Unique constraint on (employee_id, cycle_id).

Key files: `lib/db/src/schema/hr.ts` (24 tables), `artifacts/api-server/src/routes/hr.ts` (CRUD endpoints), `artifacts/hims/src/pages/HumanResources.tsx` (tabbed frontend), `artifacts/hims/src/pages/hr/AttendanceBiometricsTab.tsx` (attendance & biometrics), `artifacts/hims/src/pages/hr/AnalyticsTab.tsx` (analytics), `artifacts/hims/src/pages/hr/AppraisalTab.tsx` (appraisals).
API base: `/api/hr/*`. Frontend route: `/hr`.

### Inventory Management System
Full inventory management module with 10 sub-tabs covering stock, procurement, and supply chain:
- **Dashboard**: 8 KPI cards (total items, stock value, low stock, expiring items, active vendors, pending indents/POs/GRN), category pie chart, stock value by type bar chart, recent transactions table.
- **Item Master**: Searchable/filterable item catalog with 20 seeded items across 10 categories (Pharmaceuticals, Surgical, Equipment, Reagents, Linen, General, Implants, IT, Housekeeping, Office). Type filter (medicine/surgical/equipment/reagent/general). Add new item dialog with full fields.
- **Vendors**: 5 seeded vendors with contact/GSTIN/payment terms/rating. Card layout. Add vendor dialog.
- **Indents**: Department purchase requisitions with priority and approval workflow.
- **Purchase Orders**: PO creation with line items, auto-computed GST/totals. Expandable PO details.
- **GRN (Goods Received Notes)**: Receipt recording with batch/expiry tracking. Auto-updates stock balance and stock ledger.
- **Stock Ledger**: Dual view - Current Stock (with low stock/expiring filters) and Transaction Ledger (GRN/issue history).
- **Transfers**: Inter-department stock transfer requests.
- **Disposal**: Expired/damaged item disposal with approval workflow.
- **Reports**: Stock valuation summary, value by category chart, low stock alerts, expiring items report.

Database: 14 tables (`inv_categories`, `inv_items`, `inv_vendors`, `inv_indents`, `inv_indent_items`, `inv_purchase_orders`, `inv_po_items`, `inv_grn`, `inv_grn_items`, `inv_stock_ledger`, `inv_stock_balance`, `inv_stock_transfers`, `inv_issue_notes`, `inv_disposal_notes`).
Key files: `lib/db/src/schema/inventory.ts`, `artifacts/api-server/src/routes/inventory.ts`, `artifacts/hims/src/pages/Inventory.tsx`.
API base: `/api/inventory/*`. Frontend route: `/inventory`.

### Authentication & Authorization Module
JWT-based authentication with role-based access control (RBAC):
- **JWT Login/Logout**: Username + password authentication with bcryptjs hashing. Issues short-lived access tokens (15 min) and long-lived refresh tokens (7 days). Token refresh endpoint rotates both tokens.
- **Role-Based Access Control (RBAC)**: 9 roles: org_admin, branch_admin, doctor, nurse, receptionist, pharmacist, lab_tech, store_keeper, accountant. Each role has a predefined permission set mapping to HIMS modules. Middleware: `requireAuth`, `requireRole(...)`, `requirePermission(...)`, `branchScope`.
- **Branch Scoping**: Each user is scoped to a branch. `org_admin` sees all branches. Branch data stored in `auth_branches` table. 3 seeded branches (HQ, North Wing, South Center).
- **Session Management**: Server-side session tracking with `auth_sessions` table. Auto-logout after 30 minutes of inactivity (checked both server-side and client-side). Client tracks mouse/keyboard/scroll activity to reset timer.
- **Frontend Auth**: `AuthProvider` context wraps entire app. Login page with demo credentials. Sidebar dynamically filters navigation based on user permissions. User panel shows name, role badge, branch, and sign-out button.
- **Seeded Users**: 9 demo users across all roles (admin/admin123, dr.sharma/doctor123, nurse.priya/nurse123, reception.raj/reception123, pharma.vikram/pharma123, lab.anita/lab123, store.mohan/store123, acc.deepa/account123, branch.admin/admin123).

Database: 4 tables (`auth_branches`, `auth_users`, `auth_refresh_tokens`, `auth_sessions`).
Key files: `lib/db/src/schema/auth.ts`, `artifacts/api-server/src/routes/auth.ts`, `artifacts/api-server/src/middleware/auth.ts`, `artifacts/hims/src/contexts/AuthContext.tsx`, `artifacts/hims/src/pages/Login.tsx`.
API base: `/api/auth/*`. JWT secret: `SESSION_SECRET` env var.

### Database Schema
Comprises 66+ tables covering all aspects of HIMS, including patient data, departmental information, appointments, billing, pathology, radiology, OT, HR management, inventory management, authentication, and AI-related embeddings.

# External Dependencies

- **AI Provider**: OpenAI (accessed via Replit AI Integrations, no direct API key needed)
- **PDF Generation**: `pdfkit`, `bwip-js` (for barcodes)
- **Authentication**: `bcryptjs` (password hashing), `jsonwebtoken` (JWT tokens)
- **SMS Integration**: Twilio (requires configuration with `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER` for critical alerts)