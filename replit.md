# Overview

This project is a pnpm monorepo for a TypeScript-based Hospital Information Management System (HIMS). Its primary goal is to automate and optimize hospital operations across various departments, including Outpatient (OPD), Inpatient (IPD), digital prescriptions, lab/radiology reporting, and appointment management. A key feature is the integration of AI for clinical assistance, offering diagnostic suggestions, summarization, drug interaction checks, and semantic search of patient data, aiming to significantly enhance patient care and operational efficiency. The project envisions a comprehensive, AI-powered solution for modern healthcare, enhancing patient care and operational efficiency.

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

## Hybrid Architecture
The system employs a hybrid architecture, combining a React frontend with an Express API backend and dedicated Python FastAPI services for LLM inference, clinical AI, vision analysis, and ML predictions.

## Database ID Convention
BIGINT columns are globally parsed as JavaScript `number`s to ensure consistency across Drizzle, SSE, and JSON payloads, preventing type mismatches.

## Branch Isolation
All new modules, tables, endpoints, jobs, reports, AI features, and webhooks enforce branch scoping by default, including a `branch_id` column with a foreign key. Exceptions are made for system-wide resources like `auth_users` and `branches`.

## UI/UX and Design
The frontend features a Swiss minimalist design with a pastel color palette and clear sidebar navigation. It includes a mobile Progressive Web App (PWA) with offline capabilities. Branding and appearance settings are dynamic and customizable. Accessibility is ensured with keyboard equivalents and `aria-live` regions for drag-and-drop functionalities.

## Feature Specifications
- **Comprehensive Modules**: Includes Dashboard, Patient Management, OPD & IPD, Pathology LIS, Radiology, Operation Theater, Appointments, HR, Inventory, Pharmacy, Billing, Finance, Government ID & Case System, Referral Management, Blood Bank Management, Fleet & Ambulance Management, and Duty Roster Management.
- **Finance Module**: Full-featured financial management, including dashboards, Chart of Accounts, Journal Entries, Financial Reports, Supplier/Purchase/Payment management, Payroll, GST, TDS, Fixed Assets, Budgeting, Bank Reconciliation, Corporate Clients, and AI Insights.
- **AI Integration**: A central AI Hub offers access to MedGemma, ML, and Vision services for diagnosis assist, SOAP generation, consent management, drug interaction checks, grievance classification, predictive analytics, and image analysis. All AI suggestions require human confirmation.
- **Dashboard Management Module**: A standalone module for creating, designing, rendering, and assigning dashboards with a drag-and-drop designer, AI widget suggestions, and a "Widget Builder" for custom widgets. Real-time data integration uses Socket.IO, Server-Sent Events (SSE), and smart polling.
- **Centralized Billing Policy**: All payments are exclusively processed through the Billing module.
- **Authentication & Authorization**: JWT-based authentication with a 22-role RBAC system, mandatory branch scoping, server-side session management, and opt-in MFA (TOTP). Includes security hardening measures like Helmet headers, CORS allow-list, atomic refresh token rotation, and lockout counters.
- **Ops Hardening**: Features a pluggable cache adapter (Redis or in-process Map), OpenTelemetry integration, and versioned Drizzle migrations for database schema management.
- **Database Backups**: Automated daily custom-format `pg_dump` to object storage with configurable retention.
- **Background Jobs**: Utilizes a pluggable queue adapter (BullMQ or in-process memory queue) for asynchronous tasks with retry mechanisms.
- **Enterprise Multi-Branch Geography Hierarchy**: Managed via a dedicated settings interface.
- **Mother & Child Care (MCH) Module**: Full fertility-to-pediatrics lifecycle — Fertility Cycles (IUI/IVF/ICSI/FET with stimulation monitoring), Embryology Lab (oocyte/embryo grading, cryopreservation inventory), ANC Visits (vitals, investigations, risk flagging), Labor & Delivery (partograph tracking, real-time monitoring), Newborn Registry (APGAR, vaccination status, NICU), Pediatric Visits (growth tracking, percentiles). Includes PWA endpoints for kick counts, contractions, birth plans, and bag checklists. Specialty auto-activation wires MCH scopes based on doctor specialty (OB/GYN, Neonatology, Pediatrics). All endpoints org-scoped with IDOR guards. Comprehensive demo seed data (207 records across 19 tables) covers 5 couples, 5 fertility cycles, stimulation monitoring, embryology, cryopreservation, 6 pregnancies (including high-risk with GDM/preeclampsia/Rh-negative), 15 ANC visits with vitals progression, investigations, kick counts, contractions, birth plans, bag checklists, 2 labor records with partograph entries, 4 newborns, NICU admission with hourly vitals, IAP vaccination schedules, and pediatric growth visits. Seed runs inside a DB transaction and is idempotent (gated on mch_couples existence).
- **Virtual Consultation (VC) Addon**: An opt-in telemedicine module with dedicated tables, RBAC, and a public, unauthenticated patient portal for pre-consultation steps. Includes features like image upload, consent forms, and real-time waiting room updates.
- **Physiotherapy & Rehabilitation Addon**: An opt-in clinical module (defaultEnabled: false) registered in MODULE_REGISTRY with strict toggle gating (same pattern as VC — hidden for all users including admins when disabled). Foundation includes 18 physio_* tables (DDL in bootstrap.ts, Drizzle declarations in lib/db/src/schema/physio.ts), feature guard middleware, settings service, 13 backend route files (referrals, episodes, assessments, plans, sessions, reviews, hep, discharge, outcomes, library, ai, reports, settings), AI service client with 16 functions + in-process rule-engine fallback, and PhysioDashboard page. AI routing: physio AI calls go through a dedicated Python microservice at `PHYSIO_AI_URL` (default port 8003) — this is a separate service from the main AI Hub (port 8000/8090), ML Service (port 8001), and Vision Service (port 8002). The spec's ports 8001/8002/8003 for MedASR/MedGemma/Gemma4 are mapped through the physio AI service which proxies to the appropriate model internally. Fallback to in-process rule engine (aiFallback.ts) when the service is unavailable.
- **Vendor Portal Add-on (Inventory Module)**: Vendor-facing portal with JWT authentication, QR code generation, dispatch note management, and GRN scanning.
- **Shortage-Based Auto-Indent System**: Automates indent generation based on stock analysis.
- **Inventory AI Engine**: An 8-zone AI system for demand forecasting, anomaly detection, indent validation, vendor scoring, and NL queries, with organizational and branch-level controls.
- **Interoperability**: Includes FHIR R4 read API for patient, encounter, observation, and diagnostic reports; ABDM HIP webhooks for discover, link, confirm, consents, and health information requests; and consent-gated FHIR Bundle delivery.
- **Operations**: Features `/api/readyz` for readiness checks, public API keys with `/v1/*` read endpoints, and outbound webhooks for event notifications. Each `webhook_deliveries` row records `request_body_bytes` (BIGINT, nullable) at write time so the admin drawer can show the payload size + cap note. Rows written before this column existed are NULL; a one-shot idempotent backfill (`pnpm --filter @workspace/scripts run backfill-webhook-payload-sizes`, code in `scripts/src/backfill-webhook-payload-sizes.ts`) computes `octet_length(request_body)` for rows whose body is still stored. Rows whose body was already dropped (too-large/expired) are unrecoverable and stay blank — the UI renders these gracefully (no size note).
- **Compliance**: Incorporates an immutable hash-chained consent ledger, ECDH/HKDF/AES-GCM encryption for HIU push, and DPDP processing-notice + ledger admin tools.
- **i18n**: Supports multiple languages (English + Hindi pilot) with user preferences and a `LanguageSwitcher`, including OpenAI-powered translation for printed documents.

## Physiotherapy Module
The Physiotherapy module provides a full referral-to-discharge workflow with 56 seeded exercises, 10 protocols, 14 MCID tools, and AI-powered insights. Frontend pages include: PhysioDashboard, PhysioReferrals (queue with OPD/IPD/Walk-in source tabs and priority triage), PhysioReferralDetail, PhysioEpisodes, PhysioEpisodeDetail (9-tab view: Overview, Assessments, Plan, Sessions, Progress, HEP, Outcomes, Discharge, Documents), PhysioInitialAssessment (full clinical assessment form), PhysioTreatmentPlan (full plan builder with problems list, SMART goals, interventions, session schedule, AI plan generation with backend AiPlan contract), PhysioSessionNote (session documentation with attendance, pain slider, HEP compliance, treatments checklist, SOAP notes with AI generation via AiSoap contract), PhysioAiSoapReview (split-pane AI SOAP draft vs MedASR transcript with inline editing and confirm/apply flow, draft handoff via sessionStorage), and PhysioReports. Reusable components: AiInsightCard (AI output with model badge and disclaimer), ProgressStatusBadge (on_track/ahead/behind/plateau/deteriorating color-coded badge), BodyChartCanvas (interactive SVG front/back body diagram with pain type marking), RomMeasurementTable (joint × plane grid with active/passive/end_feel/pain and reference normals), StrengthTestGrid (muscle groups × Oxford grade 0-5 with pain toggle), SpecialTestsPanel (body-region accordion with test result dropdowns and AI-highlighted tests), OutcomeScoreForm (questionnaire-based scoring with auto-calculation and severity display), SessionTimeline (vertical timeline of all sessions with status badges and expandable note summaries). API client in `artifacts/hims/src/lib/physio-api.ts`. AI contracts align with backend `aiTypes.ts`: `generateTreatmentPlan` sends `episode_id`/`current_problems` and receives `AiPlan` (recommended_interventions, session_frequency_per_week, programme_duration_weeks, precautions_to_highlight, hep_recommended); `generateSoapNotes` sends `transcript`/`session_context` and receives `AiSoap` (subjective, objective, assessment, plan, progress_status, adverse_reaction_detected/detail). Outcome scores support NPRS, KOOS, OKS, DASH, NDI, ODI, LEFS, TUG, BBS, HOOS, WOMAC, Barthel, MAS, PSFS. Routes: `/physio/episodes/:episodeId/assessment/new`, `/physio/episodes/:episodeId/assessment/:assessmentId`, `/physio/episodes/:episodeId/plan/new`, `/physio/episodes/:episodeId/plan/:planId`, `/physio/episodes/:episodeId/session/new`, `/physio/episodes/:episodeId/session/:sessionId`, `/physio/episodes/:episodeId/session/:sessionId/soap-review`. The AssessmentsTab, PlanTab, and SessionsTab in episode detail link to the respective full pages.

## CRM Module (Database + AI Scoring)
The CRM module is integrated within the existing API server and database, with its schema and AI scoring layer implemented. It features 25 Drizzle tables with tenancy following the Org → Entity → Branch model. AI scoring services provide lead scoring, deal win probability, and account health, with deterministic, rule-based endpoints and a TypeScript client with rule-based fallbacks.

## Payments Module
A self-contained, gateway-agnostic payments module that fail-closes when no gateway is configured. It includes 5 tables for gateway settings, payment intents, transactions, refunds, and webhook events, all branch+org scoped. It uses an adapter pattern for gateway integration, with Razorpay, Stripe, PayU, and PhonePe adapters implemented. The `<PatientGatewayCheckout>` component (`artifacts/hims/src/components/PatientGatewayCheckout.tsx`) encapsulates the full inline gateway checkout state machine (intent launch, Razorpay modal, Stripe sub-dialog, polling, error handling) and is reused by both the IPD Bed Blocking tab and the Billing PaymentCollectionDialog.

## Module On/Off Toggles
Every navigable module is declared once in `lib/shared/src/module-registry.ts`. This single declaration automatically derives the Settings toggle list, Sidebar `MODULE_MAP`, backend `moduleGate` middleware path map, and frontend `<ModuleGate>` route guard. Module toggles are stored in `module_toggles` with precedence: branch override > org override > registry default. Admin REST endpoints are provided to manage module toggles.

## Testing
The `hims` artifact includes a Vitest + React Testing Library suite and a Playwright e2e suite (`artifacts/hims/e2e/`). CI validation (`.github/workflows/hims-tests.yml`) runs two parallel jobs on every change:
- **vitest**: unit and accessibility tests (`pnpm --filter @workspace/hims run test`)
- **playwright**: browser-level e2e tests against a real Postgres + API server + Vite dev server stack (`pnpm --filter @workspace/hims run test:e2e`). Traces are uploaded as CI artifacts on failure.

Additional CI steps include `typecheck-hims` and `build-hims` for TypeScript correctness and production build validation.

# External Dependencies

- **AI Provider**: OpenAI (via Replit AI Integrations)
- **PDF Generation**: `pdfkit`, `bwip-js`
- **Authentication**: `bcryptjs`, `jsonwebtoken`
- **QR Code Generation**: `qrcode`, `qrcode.react`, `@zxing/library`
- **SMS Integration**: Twilio
- **UI Components**: `react-colorful`
- **Object Storage**: Google Cloud Storage
- **Redis**: `ioredis`
- **Queue Management**: BullMQ
- **Telemetry**: OpenTelemetry
- **i18n Libraries**: `i18next`, `react-i18next`, `i18next-browser-languagedetector`
- **HTML Sanitization**: `dompurify`