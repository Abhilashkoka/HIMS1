# Overview

This project is a pnpm monorepo for a TypeScript-based Hospital Information Management System (HIMS). Its primary goal is to automate and optimize hospital operations across various departments, including Outpatient (OPD), Inpatient (IPD), digital prescriptions, lab/radiology reporting, and appointment management. A key feature is the integration of AI for clinical assistance, offering diagnostic suggestions, summarization, drug interaction checks, and semantic search of patient data, aiming to significantly enhance patient care and operational efficiency. The project envisions a comprehensive, AI-powered solution for modern healthcare.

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
BIGINT columns are globally parsed as JavaScript `number`s to ensure consistency across Drizzle, SSE, and JSON payloads, preventing type mismatches. A safety guard prevents values exceeding `Number.MAX_SAFE_INTEGER`.

## Branch Isolation (Mandatory)
Branch isolation is a non-negotiable project-wide rule. All new modules, tables, endpoints, jobs, reports, AI features, and webhooks must enforce branch scoping by default.
- **Schema rule**: All tenant or operational data tables must include a `branch_id` column with an FK to the branches table and an index.
- **Read endpoints**: Must filter results by the caller's effective branch.
- **Write endpoints**: Must stamp `branch_id` on created/updated rows from the authenticated session context; client-supplied `branch_id` values are ignored or rejected.
- **Cross-branch access**: Only permitted for explicitly whitelisted roles via a single documented helper.
- **Background jobs, exports, reports, AI features, and webhooks**: Must respect the same branch scoping as the originating user.
- **Exceptions**: Specific system-wide resources (e.g., `auth_users`, `branches`, master reference data, system settings) are exempt from branch scoping.

## UI/UX and Design
The frontend features a Swiss minimalist design with a pastel color palette and clear sidebar navigation. It includes a mobile Progressive Web App (PWA) with offline capabilities. Branding and appearance settings are dynamic and customizable at organization, branch, and user levels. All drag-and-drop functionalities must have keyboard equivalents and `aria-live` regions for accessibility.

## Feature Specifications
- **Comprehensive Modules**: Includes Dashboard, Patient Management, OPD & IPD, Pathology LIS, Radiology, Operation Theater, Appointments, HR, Inventory, Pharmacy, Billing, Finance, Government ID & Case System, Referral Management, Blood Bank Management, Fleet & Ambulance Management, and Duty Roster Management.
- **Finance Module**: Provides full-featured financial management, including dashboards, Chart of Accounts, Journal Entries (maker-checker), Financial Reports, Supplier/Purchase/Payment management (including invoice-tied and standalone advance vendor payments routed through account 1150 "Advance to Suppliers" and later matched against invoices), Payroll, GST, TDS, Fixed Assets, Budgeting, Bank Reconciliation, Corporate Clients, and AI Insights.
- **AI Integration**: A central AI Hub offers access to MedGemma, ML, and Vision services for diagnosis assist, SOAP generation, consent management, drug interaction checks, grievance classification, predictive analytics, and image analysis. All AI suggestions require human confirmation.
- **Dashboard Management Module**: A standalone module for creating, designing, rendering, and assigning dashboards with a drag-and-drop designer, AI widget suggestions, and a "Widget Builder" for custom widgets. Real-time data integration uses Socket.IO, Server-Sent Events (SSE), and smart polling.
- **Centralized Billing Policy**: All payments are exclusively processed through the Billing module.
- **Authentication & Authorization**: JWT-based authentication with a 22-role RBAC system, mandatory branch scoping, server-side session management, and opt-in MFA (TOTP). Includes security hardening measures like Helmet headers, CORS allow-list, atomic refresh token rotation, and lockout counters.
- **Ops Hardening**: Features a pluggable cache adapter (Redis or in-process Map), OpenTelemetry integration, and versioned Drizzle migrations for database schema management.
- **Database Backups**: Automated daily custom-format `pg_dump` to object storage with configurable retention.
- **Background Jobs**: Utilizes a pluggable queue adapter (BullMQ or in-process memory queue) for asynchronous tasks with retry mechanisms.
- **Enterprise Multi-Branch Geography Hierarchy**: Managed via a dedicated settings interface.
- **Vendor Portal Add-on (Inventory Module)**: Vendor-facing portal with JWT authentication, QR code generation, dispatch note management, and GRN scanning.
- **Shortage-Based Auto-Indent System**: Automates indent generation based on stock analysis.
- **Inventory AI Engine**: An 8-zone AI system for demand forecasting, anomaly detection, indent validation, vendor scoring, and NL queries, with organizational and branch-level controls.
- **Interoperability**: Includes FHIR R4 read API for patient, encounter, observation, and diagnostic reports; ABDM HIP webhooks for discover, link, confirm, consents, and health information requests; and consent-gated FHIR Bundle delivery.
- **Operations**: Features `/api/readyz` for readiness checks, public API keys with `/v1/*` read endpoints, and outbound webhooks for event notifications.
- **Compliance**: Incorporates an immutable hash-chained consent ledger, ECDH/HKDF/AES-GCM encryption for HIU push, and DPDP processing-notice + ledger admin tools.
- **i18n**: Supports multiple languages (English + Hindi pilot) with user preferences and a `LanguageSwitcher`, including OpenAI-powered translation for printed documents.

# CRM Module (Database + AI Scoring)

The CRM module lives entirely in the existing api-server / db packages and the
shared Python AI service. Only the schema and AI scoring layer have been built
so far — services, routes, and UI are intentionally out of scope.

- **Schema** (`lib/db/src/schema/crm/`): 25 Drizzle tables, all prefixed
  `crm_`, organised across 11 files matching the spec's 9 functional groups —
  accounts, contacts, leads, pipelines (pipelines / stages / deals /
  deal_stage_history), activities (activities / tasks), campaigns (templates /
  campaigns / recipients), proposals (with line_items), onboarding (with
  onboarding_tasks), account-management (contracts / health_scores), partners
  (with referrals), and support primitives (teams / team_members / segments /
  documents / notes). Re-exported via `lib/db/src/schema/crm/index.ts` and
  `lib/db/src/schema/index.ts`. Tenancy follows the existing
  Org → Entity → Branch model with the same `org_id` / `branch_id` columns
  used elsewhere in the codebase. FKs to `auth_*` tables and same-file
  siblings use `.references()`; cross-file CRM relationships are kept as plain
  `integer()` columns to avoid circular imports.
- **Migration**: a single initial migration was generated
  (`lib/db/drizzle/0000_jazzy_prism.sql`) and the CRM-only subset was applied
  directly to the database (25 CREATE TABLEs, 21 indexes, 125 FKs).
- **v2.0 schema delta** (Apr 2026): brought the schema up to the v2.0 spec's
  28-table contract. Added three new tables in `crm/support.ts`
  (`crm_lead_sources`, `crm_notifications`, `crm_ai_logs`) and topped up the
  AI columns on `crm_accounts` (`ai_health_grade`, `ai_suggested_modules`,
  `ai_duplicate_checked`, `ai_enriched_at`, `ai_insights`), `crm_leads`
  (`ai_score_grade`, `ai_predicted_value`, `ai_qualification_reason`,
  `ai_scored_at`, plus widened `ai_next_action` to 300 chars), and `crm_deals`
  (`ai_next_step_date`, `ai_competitive_intel`, `ai_predicted_close_date`,
  `ai_analysed_at`). Applied via direct SQL (drizzle-kit push hangs in this
  container).
- **Configuration knobs**: the v2.0 spec calls for the following env vars,
  consumed lazily by services as they are built. None are required for the
  schema itself:
  - `CRM_HMIS_MODE` (`embedded` | `api`, default `embedded`) — selects the
    HMIS adapter strategy.
  - `CRM_AI_ENABLED` (`true` | `false`, default `true`) — global kill-switch
    for AI enrichment; when `false`, every AI call short-circuits to its
    rule-based fallback.
  - `AI_SERVICE_URL` (default `http://localhost:8000`) and
    `CRM_AI_TIMEOUT_MS` (default `5000`) — already used by `crm-ai.ts`.
  - Optional messaging knobs (`WHATSAPP_PROVIDER`, `WATI_API_KEY`,
    `WATI_API_URL`, `SMS_PROVIDER`, `MSG91_AUTH_KEY`, `MSG91_SENDER_ID`),
    HMIS-API-mode knobs (`HMIS_API_BASE_URL`, `HMIS_API_KEY`), and PDF
    storage path (`PDF_STORAGE_PATH`, default `./uploads/crm/proposals`).
    These are referenced only by services / messaging modules that are not
    yet built.
- **AI scoring service** (`artifacts/ai-service/app/routes/crm_score.py`):
  three deterministic, rule-based endpoints registered under `/ai/crm/*` —
  `lead-score`, `deal-win-probability`, `account-health`, plus a `/health`
  probe. The service uses no external LLM dependencies.
- **AI client** (`artifacts/api-server/src/services/crm-ai.ts`): typed
  TypeScript wrapper around the Python endpoints. Every call has a local
  rule-based fallback that mirrors the service's logic, so callers always get
  a result on timeout / network error / malformed response. Configurable via
  `AI_SERVICE_URL` (default `http://localhost:8000`) and `CRM_AI_TIMEOUT_MS`
  (default 5s). The returned object's `source` field indicates whether the
  result came from the AI service or the fallback.
- **CRM Sales Operator UI** (`artifacts/hims/src/pages/crm/`, Apr 2026): the
  full Spec Parts 7–9 sales workspace lives under `/crm` in the HIMS web app.
  Pages: Leads, Deals (kanban + list), Accounts, Account 360, Pipelines,
  Campaigns, Proposals, Onboarding, Partners, Reports. Sidebar nav is gated
  on the `crm` permission. Kanban uses `@dnd-kit/core` with the dedicated
  `PUT /deals/:id/stage` endpoint via `useChangeDealStage`. The customer-
  success / health view is rendered through a `HealthSlot` placeholder so the
  sibling task can wire it in without touching this file. The typed React
  client (`artifacts/hims/src/lib/crm/api.ts`) and React Query hooks
  (`hooks.ts`) are aligned to the canonical schema column names
  (`dealValue`, `proposalStatus`, `onboardingNumber`, `partnerNumber`,
  `probabilityPct`, `displayOrder`, `stageType`, etc.) while accepting legacy
  aliases for forward compatibility. Backend list/CRUD routes are still TODO
  (only `POST /api/crm/bootstrap` exists today) — pages render error/empty
  states gracefully until those routes are added.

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