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
BIGINT columns are globally parsed as JavaScript `number`s to ensure consistency across Drizzle, SSE, and JSON payloads, preventing type mismatches. A safety guard prevents values exceeding `Number.MAX_SAFE_INTEGER`.

## Branch Isolation (Mandatory)
All new modules, tables, endpoints, jobs, reports, AI features, and webhooks must enforce branch scoping by default. This includes schema rules (each table must include a `branch_id` column with an FK), read/write endpoint rules, and specific handling for background jobs, exports, reports, AI features, and webhooks. Exceptions are made for system-wide resources like `auth_users` and `branches`.

## UI/UX and Design
The frontend features a Swiss minimalist design with a pastel color palette and clear sidebar navigation. It includes a mobile Progressive Web App (PWA) with offline capabilities. Branding and appearance settings are dynamic and customizable. Accessibility is ensured with keyboard equivalents and `aria-live` regions for drag-and-drop functionalities.

## Feature Specifications
- **Comprehensive Modules**: Includes Dashboard, Patient Management, OPD & IPD, Pathology LIS, Radiology, Operation Theater, Appointments, HR, Inventory, Pharmacy, Billing, Finance, Government ID & Case System, Referral Management, Blood Bank Management, Fleet & Ambulance Management, and Duty Roster Management.
- **Finance Module**: Full-featured financial management, including dashboards, Chart of Accounts, Journal Entries (maker-checker), Financial Reports, Supplier/Purchase/Payment management, Payroll, GST, TDS, Fixed Assets, Budgeting, Bank Reconciliation, Corporate Clients, and AI Insights.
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

## CRM Module (Database + AI Scoring)
The CRM module is integrated within the existing API server and database, with its schema and AI scoring layer implemented. It features 25 Drizzle tables with tenancy following the Org → Entity → Branch model. AI scoring services provide lead scoring, deal win probability, and account health, with deterministic, rule-based endpoints and a TypeScript client with rule-based fallbacks.

## Payments Module
A self-contained, gateway-agnostic payments module that fail-closes when no gateway is configured. It includes 5 tables for gateway settings, payment intents, transactions, refunds, and webhook events, all branch+org scoped. It uses an adapter pattern for gateway integration, with Razorpay, Stripe, PayU, and PhonePe adapters implemented. All money is stored in the smallest currency unit (paise/cents) as integers to avoid float drift.

**Secrets contract**: Secret values are NEVER stored in the database or accepted via the admin API. The admin UI only stores the *name* of the env var that holds the secret. Admins must add the actual values via the Replit Secrets manager (no app redeploy needed):
- `RAZORPAY_KEY_SECRET` — Razorpay API key secret (paired with the Key ID configured in the admin page).
- `RAZORPAY_WEBHOOK_SECRET` — Razorpay webhook signing secret. Required to accept inbound webhooks; the receiver returns 400 if the secret is missing or signature verification fails.
- `STRIPE_SECRET_KEY` — Stripe API secret key (`sk_test_…` / `sk_live_…`). Paired with the Publishable Key configured in the admin page.
- `STRIPE_WEBHOOK_SECRET` — Stripe webhook signing secret (`whsec_…`). Required to accept inbound webhooks.
- `PAYU_MERCHANT_KEY` — PayU Merchant Key. Stored in the admin page's "Key Id" field, NOT in env. Listed here for completeness; admins paste it into the UI.
- `PAYU_MERCHANT_SALT` — PayU Merchant Salt. Used to compute SHA-512 request hashes for PayU's `_payment` and `postservice.php` endpoints.
- `PAYU_WEBHOOK_SECRET` — PayU webhook hash secret. Used to verify the SHA-512 reverse hash on inbound PayU webhooks. On most accounts this is the same value as `PAYU_MERCHANT_SALT`, but the env var is separate so admins can rotate either independently.
- `PHONEPE_SALT_KEY` — PhonePe Salt Key. Used to compute the `X-VERIFY` SHA-256 header on outbound API calls (Pay, Refund, Status).
- `PHONEPE_SALT_INDEX` — PhonePe Salt Index (small integer, typically `1`). Appended to the `X-VERIFY` header. Defaults to `"1"` if unset. For per-branch salt keys (e.g. `PHONEPE_SALT_KEY_NORTH_WING`), the adapter looks up the matching `PHONEPE_SALT_INDEX_NORTH_WING` first, then falls back to the bare `PHONEPE_SALT_INDEX`, then to `"1"`.
- `PHONEPE_WEBHOOK_SECRET` — PhonePe S2S callback secret. Used to verify `X-VERIFY` on inbound webhooks. On most accounts this is the same value as `PHONEPE_SALT_KEY`, but the env var is separate so admins can rotate either independently.

**Sandbox probe before going live**: PayU and PhonePe both ship with unit-tested adapters but no end-to-end coverage against the real sandboxes. Before flipping a tenant from `mode = test` to `mode = live`, an admin must walk the create-order → pay → webhook → partial refund → refund-webhook happy-path against `https://test.payu.in` and `https://api-preprod.phonepe.com/apis/pg-sandbox`. The runbook lives at `docs/runbooks/payments-sandbox-probe.md` and a one-shot helper is at `pnpm --filter @workspace/scripts run payments-sandbox-probe`. Known sandbox quirks (PayU webhook hash trailing pipes, PhonePe per-branch salt-index lookup, dashboard-side webhook URL whitelisting) are catalogued in §3 of that runbook — keep it in sync when you find new ones.

**Webhooks**: `POST /api/payments/webhooks/:gateway` receives raw bodies (preserved by an Express `verify` hook), iterates enabled gateway rows trying each configured webhook secret for HMAC verification, and attributes the event to the matched org/branch. Events are idempotent on `(gateway, eventId)`. Refund webhooks UPSERT existing refund rows by `gatewayRefundId` so refunds initiated by `issueRefund` correctly transition to `succeeded`/`failed` and release reserved capacity.

**Concurrency**: `issueRefund` uses a two-phase pattern — a transaction with `SELECT … FOR UPDATE` on the parent intent runs the idempotency check + SUM-bound + INSERT of a `requested` row, then the gateway call happens outside the lock. Prevents over-refunding under concurrent requests.

## Module On/Off Toggles (Settings → Modules)

Every navigable module is declared once in the shared registry at
`lib/shared/src/module-registry.ts` (`MODULE_REGISTRY` + `MODULE_CATEGORY_ORDER`).
Each entry carries `key`, human-readable `label`, `category`
(`clinical | operations | billing | crm | admin`), `defaultEnabled`, a
`required` flag for modules that must never be disabled (currently `settings`
and `dashboard`), and `paths`: the URL prefixes the module owns. From that
single declaration the platform automatically derives the Settings toggle
list, the Sidebar `MODULE_MAP` (so disabled modules vanish from the nav),
the backend `moduleGate` middleware path map, and the frontend
`<ModuleGate>` route guard. `module_toggles` (see
`lib/db/src/schema/module-toggles.ts`) stores override rows scoped by
`(org_id, branch_id?, module_key)` with two partial unique indexes so the
org-level row (NULL branch) and branch overrides coexist.

The resolver in `artifacts/api-server/src/services/module-toggles.ts` returns
the effective state with **branch override > org override > registry default**
precedence, and `disabledModulesForCaller` is what `/api/auth/permissions`
returns to the client. Org/super admins always pass every gate (sidebar,
`<ModuleGate>`, `moduleGate` API middleware) so they can navigate to
**Settings → Modules** and flip a disabled module back on. The API gate
is mounted globally in `routes/index.ts` AFTER auth/admin/toggle routers
and 403s non-admins with `{ error: "MODULE_DISABLED", moduleKey, message }`
on any request to a disabled module's path.

Admin REST surface (gated to `org_admin` / `super_admin` only — branch admins
are explicitly excluded by `requireOrgOrSuperAdmin`):
- `GET /api/admin/module-toggles` — registry, branches, current overrides, effective state
- `PUT /api/admin/module-toggles` — `{ moduleKey, branchId|null, isEnabled }` upsert
- `DELETE /api/admin/module-toggles?moduleKey=…&branchId=…` — clear an override

**Adding a new module**: append a single entry to `MODULE_REGISTRY` with
its `key`, `label`, `category`, `defaultEnabled`, and the `paths` it owns
(e.g. `paths: ["/my-module"]`). The toggle UI, sidebar gating, route guard,
and API enforcement all pick it up automatically — no extra wiring needed.
Set `required: true` only if the app would break without the module.

## Testing

The `hims` artifact ships with a Vitest + React Testing Library suite (`artifacts/hims/vitest.config.ts`, jsdom). Run it locally with `pnpm --filter @workspace/hims test`.

It is also wired into CI-style validation as the `test-hims` validation step (see the validation skill), so it runs alongside `typecheck` / `build` and will catch frontend regressions in components like `WebhookSubscriptions`, `CrmCustomerHealth`, and the dashboard designer.

Two companion validation steps cover the rest of the artifact's quality gates:

- `typecheck-hims` runs `pnpm --filter @workspace/hims typecheck` so TypeScript errors in the artifact fail the validation run.
- `build-hims` runs `pnpm --filter @workspace/hims build` so anything that compiles under Vite's loose dev pipeline but breaks the production build is caught too.

Run all three together with `startValidationRun({ commandIds: ["test-hims", "typecheck-hims", "build-hims"] })`.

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