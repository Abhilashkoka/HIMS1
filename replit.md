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

## UI/UX and Design
The frontend features a Swiss minimalist design with a pastel color palette and clear sidebar navigation. A mobile Progressive Web App (PWA) offers offline capabilities. Branding and appearance settings are dynamic and auto-saved, supporting organization, branch, and user-level customizations.

## Feature Specifications
- **Comprehensive Modules**: Includes Dashboard, Patient Management, OPD & IPD, Pathology LIS, Radiology, Operation Theater, Appointments, HR, Inventory, Pharmacy, Billing, Finance, Government ID & Case System, Referral Management, Blood Bank Management, Fleet & Ambulance Management, and Duty Roster Management.
- **Finance Module**: Full-featured financial management with dashboards, Chart of Accounts, Journal Entries (maker-checker), Financial Reports, Supplier/Purchase/Payment management, Payroll, GST, TDS, Fixed Assets, Budgeting, Bank Reconciliation, Corporate Clients, and AI Insights.
- **AI Integration**: A central AI Hub provides access to MedGemma, ML, and Vision services for diagnosis assist, SOAP generation, consent management, drug interaction checks, grievance classification, predictive analytics, and image analysis. All AI suggestions require human confirmation.
- **Dashboard Management Module**: A standalone module for creating, designing, rendering, and assigning dashboards with a drag-and-drop designer, AI widget suggestions, and a "Widget Builder" for custom widgets. Real-time data integration uses Socket.IO, Server-Sent Events (SSE), and smart polling.
- **Centralized Billing Policy**: All payments are exclusively handled through the Billing module, enforcing payment gates.
- **Authentication & Authorization**: JWT-based authentication with a 22-role RBAC system, branch scoping, server-side session management, and opt-in MFA (TOTP). Security hardening includes Helmet headers, CORS allow-list, atomic refresh token rotation, and lockout counters.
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