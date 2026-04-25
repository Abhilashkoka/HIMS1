# Overview

This project is a pnpm monorepo for a TypeScript-based Hospital Information Management System (HIMS). It aims to automate and streamline hospital operations across Outpatient (OPD) and Inpatient (IPD) departments, digital prescriptions, lab/radiology reporting, appointment management, and extensive administrative functions. A core innovation is the integration of AI for clinical assistance, including diagnosis suggestions, summarization, drug interaction checks, and semantic search of patient data, designed to enhance patient care and operational efficiency.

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
The system uses a hybrid architecture with a React frontend, an Express API backend, and dedicated Python FastAPI services for LLM inference, clinical AI, vision analysis, and ML predictions.

## Database id convention (BIGINT → JS number)

`lib/db/src/index.ts` installs a global `pg` INT8 type parser so every BIGINT column (BIGSERIAL primary keys, FK columns, etc.) comes back from raw `db.execute(sql\`...\`)` calls as a JavaScript `number`, matching what Drizzle's typed `bigint(..., { mode: "number" })` columns and SSE/JSON payloads already use. This is a project-wide convention: TypeScript types in services and route handlers should declare BIGINT id columns as `id: number`, and client code may safely use them as `Map`/`Set` keys or compare them with `===` against ids that arrived through other paths.

Without the parser, `pg` returns BIGINT as strings while typed Drizzle queries and our JSON payloads return numbers — and the strings sneak past `: number` casts because they are cast via `unknown`. Task #413 was filed after a real production bug where `recentlyChangedSubs.get(s.id)` silently missed because the Map key was a number and `s.id` was a string.

Safety guard: the parser throws if a BIGINT value exceeds `Number.MAX_SAFE_INTEGER` (2^53 - 1). For BIGSERIAL ids this never happens in practice, but if a future column legitimately needs to hold values beyond that range, cast it to text in SQL (`SELECT external_id::text AS external_id`), use Drizzle's `bigint(..., { mode: "bigint" })`, or store the column as TEXT — do not disable the parser.

## Branch Isolation (Mandatory)
Branch isolation is a **non-negotiable, project-wide rule**. Every new module, table, endpoint, job, report, AI feature, and webhook must enforce branch scoping by default. This is not an optional capability — it is a hard requirement for every change going forward, and executor agents must treat it as such without being reminded per task.

- **Schema rule**: Every table that stores tenant or operational data MUST include a `branch_id` column with the standard FK to the branches table and an index suitable for branch-filtered queries. New migrations that add such tables without `branch_id` are not acceptable.
- **Read endpoints**: Every read endpoint MUST filter results by the caller's effective branch (or the explicit set of branches granted to multi-branch roles). It is never acceptable to return rows from other branches by default.
- **Write endpoints**: Every write endpoint MUST stamp `branch_id` on created/updated rows from the caller's authenticated session context. Client-supplied `branch_id` values MUST NOT be trusted; if present in a payload they must be ignored or rejected.
- **Cross-branch access**: Cross-branch reads or writes are only permitted for explicitly whitelisted roles (e.g., org-wide admins) and MUST go through a single documented helper that records the cross-branch intent. Ad-hoc bypassing of branch filters in route handlers is prohibited.
- **Background jobs, exports, reports, AI features, and webhooks**: All asynchronous and out-of-band code paths (queued jobs, scheduled tasks, CSV/PDF exports, dashboards, AI prompts/responses, inbound and outbound webhooks) MUST respect the same branch scoping as the originating user or subscription. Persisted job payloads must carry `branch_id` so workers can re-establish scope.

### Exceptions (org-wide, non-branch-scoped)
The following resources are legitimately org-wide and do not require a `branch_id` column or branch filtering. This list is exhaustive — anything not listed here is assumed to be branch-scoped:
- `auth_users`, roles, permissions, and other identity/RBAC tables (users may belong to multiple branches; branch membership is modeled separately).
- The `branches` and geography hierarchy tables themselves (organization, region, zone, branch).
- Master/reference data shared across the organization (e.g., ICD/LOINC codes, drug master, system-defined templates).
- System settings, feature flags, and infrastructure tables (cache, queue, migrations, audit log envelopes, API keys not tied to a branch). The append-only, hash-chained ABDM consent ledger (`abdm_consent_ledger`) falls under "audit log envelopes" — it is an integrity-protected compliance log of consent gateway events whose branch attribution is recoverable by joining `consent_id → abdm_consent_artefacts.patient_id → patients.registration_branch_id`.
- The `branding_settings` table, which uses its own `(scope, scope_id)` model covering organization / branch / user scopes.
- Org-wide scheduling and digest tables that already key on `org_id`: `report_schedules`, `admin_alert_digest_schedule`, `admin_alert_digest_log`. Push subscriptions (`push_subscriptions`) are per-user and likewise out of scope.
- Pharmacy master/reference tables that store org-wide policy (not patient transactions): drug formulary and restriction policies, compounding worksheets/recipes, counselling templates, and PvGI (PharmacoVigilance) ADR templates submitted to the national agency. Opened multi-dose vial / package tracking is intentionally NOT included — it stores operational per-vial usage that may be branch-sensitive and is flagged for re-validation in the audit report.
- TPA / insurer master data: insurance companies, plans, and tariff schedules (`tpa-insurance` master tables). Per-patient cashless bills, preauth and claim records remain branch-scoped via `insurance_bills.branch_id` and the documented helpers.
- Roster master tables: `locum_pool_types`, `locum_agencies`, `locum_staff` (which carries an `eligible_branch_ids` JSON list), and `mandatory_training_master`. Per-staff roster, attendance, locum requests, and training records are branch-scoped via `staff_roster_profile.branch_id` or the parent locum request.
- Blood-bank master tables only: `blood_bank_config`, `blood_groups`, `blood_components`, `tti_tests`, `compatibility_matrix`, `deferral_master`, `bb_storage_equipment`. Donor, donation, unit issuance, crossmatch, and request tables are NOT exempt — they store per-patient / per-branch transactions and must carry branch scope (currently flagged as a gap, see audit report).
- Government scheme catalog only (`government_schemes`). Per-patient scheme transactions (`pmjay_transactions`, `cghs_transactions`, `echs_transactions`) are NOT exempt — they must be branch-scoped (currently flagged as a gap, see audit report).

If a new module genuinely needs to be org-wide, it must be explicitly justified and added to this exceptions list in the same change.

The current state of branch-isolation coverage across every existing module — including remaining gaps and the evidence behind each entry above — is documented in `docs/branch-isolation-audit.md`.

## UI/UX and Design
The frontend features a Swiss minimalist design with a pastel color palette and clear sidebar navigation. A mobile Progressive Web App (PWA) offers offline capabilities. Branding and appearance settings are dynamic and auto-saved, supporting organization, branch, and user-level customizations.

### Drag-and-drop accessibility
Every drag-and-drop, sortable, drop-zone, or pointer-driven move/resize affordance in the HIMS frontend must ship with a keyboard equivalent (Space-to-pickup, arrow-to-move, Space-to-drop, Escape-to-cancel) and a polite `aria-live` region — the reference implementation is the saved-views grip in `artifacts/hims/src/pages/admin/WebhookSubscriptions.tsx`. The complete inventory of existing DnD surfaces, their current keyboard story, and any open follow-ups is documented in `docs/dnd-accessibility-audit.md`. Update that audit in the same change whenever you add or modify a DnD surface.

## Feature Specifications
- **Comprehensive Modules**: Includes Dashboard, Patient Management, OPD & IPD, Pathology LIS, Radiology, Operation Theater, Appointments, HR, Inventory, Pharmacy, Billing, Finance, Government ID & Case System, Referral Management, Blood Bank Management, Fleet & Ambulance Management, and Duty Roster Management.
- **Finance Module**: Full-featured financial management with dashboards, Chart of Accounts, Journal Entries (maker-checker), Financial Reports, Supplier/Purchase/Payment management, Payroll, GST, TDS, Fixed Assets, Budgeting, Bank Reconciliation, Corporate Clients, and AI Insights.
- **AI Integration**: A central AI Hub provides access to MedGemma, ML, and Vision services for diagnosis assist, SOAP generation, consent management, drug interaction checks, grievance classification, predictive analytics, and image analysis. All AI suggestions require human confirmation.
- **Dashboard Management Module**: A standalone module for creating, designing, rendering, and assigning dashboards with a drag-and-drop designer, AI widget suggestions, and a "Widget Builder" for custom widgets. Real-time data integration uses Socket.IO, Server-Sent Events (SSE), and smart polling.
- **Centralized Billing Policy**: All payments are exclusively handled through the Billing module, enforcing payment gates.
- **Authentication & Authorization**: JWT-based authentication with a 22-role RBAC system, branch scoping (see the "Branch Isolation (Mandatory)" section — non-negotiable for all new modules), server-side session management, and opt-in MFA (TOTP). Security hardening includes Helmet headers, CORS allow-list, atomic refresh token rotation, and lockout counters.
- **Ops Hardening**: Includes a pluggable cache adapter (Redis or in-process Map), OpenTelemetry integration for tracing, and a shift to versioned Drizzle migrations for database schema management.
- **Database Backups**: Automated daily custom-format `pg_dump` to object storage with configurable retention, managed by a scheduler. Admin endpoints for manual backup triggering and listing.
- **Background Jobs**: Pluggable queue adapter (BullMQ or in-process memory queue) for asynchronous tasks like email sending and PDF generation, with retry mechanisms.
- **Enterprise Multi-Branch Geography Hierarchy**: Managed via a dedicated settings interface.
- **Vendor Portal Add-on (Inventory Module)**: Vendor-facing portal with separate JWT authentication, QR code generation, dispatch note management, and GRN scanning.
- **Shortage-Based Auto-Indent System**: Automates indent generation based on stock shortage analysis with verification.
- **Inventory AI Engine**: 8-zone AI system for demand forecasting, anomaly detection, indent validation, vendor scoring, and NL queries, with toggles for organizational and branch-level control.
- **Interoperability (Phase 3)**:
    - **FHIR R4 read API**: Read-only endpoints for Patient, Encounter, Observation, and DiagnosticReport, mounted at `/api/fhir/R4/*`, with RBAC and FHIR `OperationOutcome` for errors.
    - **ABDM HIP webhooks + admin**: Inbound webhooks for discover, link, confirm, consents, and health information requests with fail-closed authentication. Outbound calls are logged and managed.
    - **Consent-gated FHIR Bundle delivery**: `abdm:deliver-hi` job triggered by inbound health information requests, with multi-layer consent gating and secure data handling.
- **Operations (Phase 5)**:
    - **`/api/readyz`**: Dependency probe for readiness checks (DB, cache, queue).
    - **Public API keys + `/v1/*` read endpoints**: Public API with API key authentication, granular scopes, and tenant-scoped data access.
    - **Outbound webhooks**: System for delivering event notifications to external services with configurable subscriptions, secure signatures, and exponential backoff retry logic.
- **Compliance (Phase 4)**:
    - **Immutable consent ledger**: Hash-chained, append-only audit log for consent events (`abdm_consent_ledger`) ensuring data integrity and tamper-evidence.
    - **ECDH/HKDF/AES-GCM encryption for HIU push**: Secure encryption of FHIR bundles during Health Information User (HIU) push, with fail-closed behavior for plaintext deliveries in production.
    - **DPDP processing-notice + ledger admin**: Admin tools for managing processing notices and verifying the integrity of the consent ledger.
- **i18n**: Multi-language support (English + Hindi pilot) with user preferences and a `LanguageSwitcher`. Printed documents can be translated into 11 Indian languages via an OpenAI-powered translation service.

# Operational Environment Variables

Operator-tunable knobs for background jobs and retention windows. All
have sensible defaults — set them only when you need to override the
default for a specific environment.

## Webhooks

- **`WEBHOOK_SHARED_VIEW_EVENTS_RETENTION_DAYS`** (default: `30`) —
  How many days of `webhook_shared_view_events` rows to keep. The
  shared-view event log is append-only: every time an admin edits or
  deletes an org-shared saved view (the chips on the Webhook
  Subscriptions page), a row is logged so other admins see an in-app
  toast on their next visit. Rows older than this window are pruned
  by a periodic background job. Set to a positive integer; zero,
  negative, or non-numeric values fall back to the default.
- **`WEBHOOK_SHARED_VIEW_EVENTS_PURGE_INTERVAL_MS`** (default:
  `86400000`, i.e. 24 hours) — How often the shared-view event purger
  runs. Lower it (e.g. for tests) to prune more aggressively; raise
  it on quiet environments to reduce background work. Non-positive
  or non-numeric values fall back to the default.

### Multi-replica presence

- **`REDIS_URL`** also gates the cross-process fanout for the
  shared-view "someone is editing" indicator (Task #405). The
  in-memory `presenceMap` in `services/public-api/saved-views.ts`
  is per-process: without a cross-process bus, an admin connected
  to replica A would never see an admin editing on replica B and
  the indicator would silently disagree across tabs depending on
  which replica the SSE happened to land on. When `REDIS_URL` is
  set, every `pingSharedViewPresence` / `clearSharedViewPresence`
  call also publishes a presence op on the
  `hims:shared_view_presence_ops` Redis pub/sub channel; every
  other API process subscribes to that channel and applies
  inbound ops to its OWN local `presenceMap` (fresh `lastSeenAt`).
  The local emit-on-change path then drives the existing SSE
  forwarder so connected admins on any replica see other
  replicas' editors join/leave within ~1s. The 12s TTL sweeper
  still runs locally on every replica, so a crashed publisher's
  editors drop out within (TTL + sweep tick) ≈ 17s without any
  replica-to-replica handshake. Without `REDIS_URL` the bus is a
  deliberate no-op — single-process deployments see zero
  behaviour change and the in-process fast path the existing
  presence tests assert on is preserved verbatim.

### Notify-on-hide for shared chips (Task #404)

When an admin newly hides a peer's org-shared saved-view chip (the
chips on the Webhook Subscriptions page), a targeted `hidden_by`
event is enqueued for the chip's author and surfaced as an in-app
toast on the author's next poll. The pipeline reuses the existing
`webhook_shared_view_events` feed:

- Schema: `webhook_shared_view_events.target_user_id` (nullable)
  scopes an event to a single recipient. Broadcast events
  (`updated`, `deleted`) leave it NULL; per-author heads-ups set it
  to the author's user id. `webhook_saved_views.notify_on_hide`
  (BOOLEAN, default `true`) is the per-chip opt-out the author
  controls. Both columns are added idempotently in
  `bootstrapSavedViews()` via `ALTER TABLE ... ADD COLUMN IF NOT
  EXISTS`.
- Trigger: `setSharedViewPref` only emits when the actor is NOT the
  author, the chip's `notify_on_hide` is true, and the prior pref
  was unhidden (the false→true edge). Re-PUTting `hidden=true` on
  an already-hidden chip is silent so duplicate UI clicks don't
  spam the author. Unhide → re-hide DOES re-notify.
- Read paths: the toast poll (`GET /events?includeSelf=0`) returns
  broadcast events PLUS targeted events whose `target_user_id`
  matches the caller. The audit history panel
  (`?includeSelf=1`) keeps returning broadcast-only rows so the
  org-wide log stays uncluttered. The SSE handler applies the same
  filter on the live stream.
- Opt-out: `PUT /api/public-api/webhooks/saved-views/notify-on-hide/:name`
  accepts `{ notifyOnHide: boolean }` and is gated to the chip's
  author (403 otherwise; 404 if missing). The Webhook
  Subscriptions chip row exposes a Bell / BellOff toggle next to
  the EyeOff button on shared chips the caller authored.

### One-shot backfills

- **`webhook_shared_view_events.filters_snapshot` backfill** (Task #435):
  Task #359 added a `filters_snapshot` JSONB column to
  `webhook_shared_view_events` so the audit panel can render a per-row
  filter summary and let admins click Apply on an OLD row to restore
  that exact prior state. The column starts populating only for
  events recorded AFTER the deploy that introduced it; legacy rows
  show up as a snapshot-less audit entry whose Apply button silently
  falls back to the live chip's current state. To close that gap on
  upgrade, `bootstrapSavedViews()` runs
  `backfillSharedViewEventSnapshots()` exactly once per process at
  startup. It copies the CURRENT filter values from the matching
  `webhook_saved_views` row (scope='org', same `org_id` + `name`) into
  every legacy event whose snapshot is still NULL. The UPDATE is
  idempotent — its `WHERE filters_snapshot IS NULL` clause means
  snapshots captured at event time are never overwritten, and rows
  whose view has since been deleted/renamed simply stay NULL (the
  audit panel falls back to the live chip in that case). No operator
  action is required after deploy; the function is also exported so a
  one-shot admin script can invoke it directly if a future migration
  ever needs to re-trigger it.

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

# External Dependencies

- **AI Provider**: OpenAI (via Replit AI Integrations)
- **PDF Generation**: `pdfkit`, `bwip-js`
- **Authentication**: `bcryptjs`, `jsonwebtoken`
- **QR Code Generation**: `qrcode`, `qrcode.react`, `@zxing/library`
- **SMS Integration**: Twilio
- **UI Components**: `react-colorful`
- **Object Storage**: Google Cloud Storage (for database backups)
- **Redis**: `ioredis` (for cache and queue management)
- **Queue Management**: BullMQ (when Redis is enabled)
- **Telemetry**: OpenTelemetry
- **i18n Libraries**: `i18next`, `react-i18next`, `i18next-browser-languagedetector`
- **HTML Sanitization**: `dompurify` (for translated print content)