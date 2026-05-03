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

## Physiotherapy & Rehabilitation Module
A 12-phase Physio module is implemented end-to-end across `artifacts/api-server` (routes under `/api/physio/*`) and `artifacts/hims` (pages under `/physio/*`). Phases 10–12 add: AI assists (16 functions) backed by a separate Python FastAPI artifact at `artifacts/physio-ai/` (port 8003, registered as the `Physio AI Service` workflow), with a per-org settings panel (`physioAiMasterEnabled` + 16 per-function flags) and an in-process rule-engine fallback so every AI route still returns a structured response when the Python service is unreachable; a reports/analytics surface (`/api/physio/reports/*` and `/physio/reports`) covering summary KPIs, outcomes/MCID, attendance, IPD-rehab, HEP compliance, per-physio performance, and a weekly AI recap, all branch-scoped (org/super_admin see every branch; branch-restricted users see only their own data, with `physio_outcome_scores` joined to `physio_care_episodes` since it has no `branch_id` of its own); and an hourly scheduler that drives no-show risk scoring, HEP nudges, review reminders, and weekly population analytics. Outcome scoring is direction-aware per instrument (NPRS/ODI/NDI/DASH/TUG decrease-is-better; KOOS/OKS/LEFS/BBS increase-is-better) so deterioration is never flagged as MCID-positive.

## Branch Isolation
All new modules, tables, endpoints, jobs, reports, AI features, and webhooks must enforce branch scoping by default, including a `branch_id` column with a foreign key. Exceptions are made for system-wide resources like `auth_users` and `branches`.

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
- **Virtual Consultation (VC) Addon — Foundation**: Opt-in telemedicine module gated by a dedicated `vcFeatureGuard` (admins NOT exempt) emitting `VC_MODULE_DISABLED` / `BRANCH_VC_DISABLED`. Foundation includes 20 `vc_*` tables (slots, appointments, sessions, waiting room, triage, clinical notes, prescriptions + items, consents, feedback, subscription plans/members/usage, corporate plans/employees/invoices, AI/compliance/notification logs) with full FK graph (CASCADE for owner→child, RESTRICT for cross-domain). 17 boolean AI toggle columns + Deepgram-key column on `org_settings`. RBAC seeds the `vc` module (9 screens × 28 tabs) and 3 roles (`vc_coordinator` full grant, `vc_doctor`/`vc_receptionist` overlays via `parent_role_key`). React shell at `/vc` (placeholder dashboard) and `/vc/settings` (master switch + 6 sectioned AI toggle groups + Deepgram-key input that never echoes the plaintext key back). Subscriptions, corporate plans, WebRTC live rooms, AI integrations, and remaining ~18 pages land in dependent tasks #956–#963.
- **VC Patient Portal (Pre-Consult)**: Public, unauthenticated patient-facing pages reachable via one-time `join_token` URL OUTSIDE the authenticated HMS shell. Six mobile-first (375×667, max-w-[420px]) pages — JoinConsultation (shows doctor + scheduled time + branch + fee), TriageForm, ConsentForm, OtpVerify, WaitingRoomLanding, FeedbackForm — under `/vc/*` and `/vc/feedback/:token` (token-gated, NOT bare apptId). Backed by a dedicated `/api/public/vc/*` Express router with `requireValidJoinToken` middleware emitting typed errors (`INVALID_JOIN_TOKEN` 404, `JOIN_TOKEN_EXPIRED` 410, `APPOINTMENT_CANCELLED` 410, `JOIN_TOKEN_ALREADY_USED` 410, `APPOINTMENT_STATUS_INVALID` 410). Middleware enforces an appointment-status whitelist — defaults to `scheduled|checked_in|in_consultation` for portal progression; feedback router opts into `completed|ended|no_show` via `allowedStatuses`. Re-uses `vcFeatureGuard` so module-off orgs get `VC_MODULE_DISABLED` 403 even on the public surface. Four-layer rate limiting (override `DISABLE_RATE_LIMIT=1` in tests, read at request time): per-IP 5/min (`portalIpLimiter`), per-token 50/hour (`portalTokenLimiter`), per-IP+token 10/min (`otpLimiter`) on OTP send/verify, and per-IP+token 30/min (`waitingRoomPollLimiter`) DEDICATED to the waiting-room poll route. The strict IP+token limiters explicitly SKIP the waiting-room poll path so an extended wait (frontend polls every 8s, potentially for many minutes) cannot 429 the patient out of the room. Token-bucket key is parsed from the URL PATH via regex (NOT from `req.params.token`, which is empty at the `router.use` middleware level — relying on it would have bucketed every request under a shared `nope` key, defeating the per-token cap entirely). OTP uses a fresh `vc_join_otp` table (6-digit code, 5-min TTL, dev mode returns plaintext `devCode`). `enter-waiting-room` is the burn point — pre-room steps DO NOT burn; once burned, waiting-room poll, image GET, and feedback endpoints (allowBurned) still accept the token. Triage image upload via `POST /triage/:token/upload` accepts raw bytes (Content-Type: image/jpeg|png, ≤5MB), magic-byte validates JPEG/PNG, persists to `vc_portal_uploads` (own bytea table separate from EHR; future task can swap to object storage behind the same URL contract), caps at 5 attachments per appointment, returns token-scoped retrieval URL. ConsentForm captures patient name + drawn (canvas) OR typed e-signature + optional separate `recording` consent row (only POSTed when ticked, so absence is unambiguous in audit trail). Server validates per-mode: `drawn` requires `signatureImageUrl`, `typed` requires `signatureText` (typed name persisted in `template_body`), `checkbox` is attestation-only. WaitingRoomLanding response now embeds `doctor: { displayName, specialization, photoUrl }` (joined from `doctorsTable`) so the doctor card renders without a second round-trip; runs one-shot mic+camera permission self-test via `getUserMedia` and reads `navigator.connection.effectiveType` for network indicator. Spec-compatibility alias `GET /feedback/appt/:apptId?token=` accepted alongside the canonical `/feedback/:token`; the middleware enforces `req.params.apptId === appointment.id` so the alias cannot reopen the IDOR. Frontend uses plain `fetch` with `credentials: "omit"` (NOT `authFetch`) so stale Bearer tokens never leak; routes mounted in `App.tsx` BEFORE `ProtectedRoutes`. 16 supertest integration tests + 4 Vitest/RTL ConsentForm tests pass.
- **Vendor Portal Add-on (Inventory Module)**: Vendor-facing portal with JWT authentication, QR code generation, dispatch note management, and GRN scanning.
- **Shortage-Based Auto-Indent System**: Automates indent generation based on stock analysis.
- **Inventory AI Engine**: An 8-zone AI system for demand forecasting, anomaly detection, indent validation, vendor scoring, and NL queries, with organizational and branch-level controls.
- **Interoperability**: Includes FHIR R4 read API for patient, encounter, observation, and diagnostic reports; ABDM HIP webhooks for discover, link, confirm, consents, and health information requests; and consent-gated FHIR Bundle delivery.
- **Operations**: Features `/api/readyz` for readiness checks, public API keys with `/v1/*` read endpoints, and outbound webhooks for event notifications.
- **Webhook Subscriptions — Heads-up notifications (Notify-on-hide)**: Authors of shared filter chips on the Webhook Subscriptions page receive a heads-up when other admins hide their chip. The per-chip Bell toggle (Task #404) is supplemented by a "Heads-up notifications" pane (Task #461) that lists every chip the caller authored with checkboxes + select-all/clear-all + bulk Mute/Enable. A user-level default switch sits at the top of the same pane: brand-new shared chips inherit it on insert (read via `getNotifyOnHideDefault` keyed on `(orgId, userId)`, default TRUE for back-compat). Backend routes: `PUT /public-api/webhooks/saved-views/notify-on-hide-bulk` (author-only — service-layer UPDATE is scoped `WHERE user_id = $caller`, with non-author chips returned in `skipped`), and `GET`/`PUT /public-api/webhooks/saved-views/notify-on-hide-default`. Storage: a `webhook_user_view_prefs` table (org_id, user_id, notify_on_hide_default BOOLEAN, updated_at) bootstrapped by the saved-views service alongside its other tables.
- **Compliance**: Incorporates an immutable hash-chained consent ledger, ECDH/HKDF/AES-GCM encryption for HIU push, and DPDP processing-notice + ledger admin tools.
- **i18n**: Supports multiple languages (English + Hindi pilot) with user preferences and a `LanguageSwitcher`, including OpenAI-powered translation for printed documents.

## CRM Module (Database + AI Scoring)
The CRM module is integrated within the existing API server and database, with its schema and AI scoring layer implemented. It features 25 Drizzle tables with tenancy following the Org → Entity → Branch model. AI scoring services provide lead scoring, deal win probability, and account health, with deterministic, rule-based endpoints and a TypeScript client with rule-based fallbacks.

## Payments Module
A self-contained, gateway-agnostic payments module that fail-closes when no gateway is configured. It includes 5 tables for gateway settings, payment intents, transactions, refunds, and webhook events, all branch+org scoped. It uses an adapter pattern for gateway integration, with Razorpay, Stripe, PayU, and PhonePe adapters implemented. All money is stored in the smallest currency unit (paise/cents) as integers to avoid float drift. Secret values are never stored in the database, only their names are configured, with actual values retrieved from environment variables. Webhooks receive raw bodies, verify HMAC signatures, and attribute events to the matched org/branch. Refund concurrency is managed with a two-phase pattern using `SELECT … FOR UPDATE`.

## Webhooks — Hide-notification digests
Two complementary digests notify shared-chip authors when peers hide their chips:
- **Immediate digest** (`saved-views-hide-digest.ts`, 5-minute cadence) — claims `webhook_shared_view_events.notified_at` atomically and emails one message per (author, view) for live authors. Per-chip `notify_on_hide=false` suppresses the source event so neither digest sees it.
- **Author rollup digest** (Task #462, `saved-views-author-digest.ts`, hourly tick) — opt-in per author at the user-preferences level (`webhook_shared_view_author_digest_prefs`, daily or weekly). Catches authors who were offline when the immediate burst fired. Idempotency uses a per-user `last_event_id` watermark plus `last_period_id` (`YYYY-MM-DD` for daily, `YYYY-Www` for weekly); the watermark is advanced only after `sendMail` succeeds. First-time opt-in anchors the watermark to the current MAX event id so authors don't get a backfill flood. REST: `GET/PUT /public-api/webhooks/saved-views/hide-digest-preference`. Tick interval overridable via `SHARED_VIEW_AUTHOR_DIGEST_INTERVAL_MS`.

## Module On/Off Toggles
Every navigable module is declared once in `lib/shared/src/module-registry.ts`. This single declaration automatically derives the Settings toggle list, Sidebar `MODULE_MAP`, backend `moduleGate` middleware path map, and frontend `<ModuleGate>` route guard. Module toggles are stored in `module_toggles` with precedence: branch override > org override > registry default. Admin REST endpoints are provided to manage module toggles.

## Testing
The `hims` artifact includes a Vitest + React Testing Library suite. CI validation includes `test-hims`, `typecheck-hims`, and `build-hims` steps to ensure frontend quality, TypeScript correctness, and successful production builds.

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