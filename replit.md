# Overview

This project is a pnpm monorepo for a TypeScript-based Hospital Information Management System (HIMS). Its primary goal is to automate and streamline hospital operations across Outpatient (OPD) and Inpatient (IPD) departments, digital prescriptions, lab/radiology reporting, appointment management, and extensive administrative functions. A core innovation is the integration of AI for clinical assistance, including diagnosis suggestions, summarization, drug interaction checks, and semantic search of patient data, aiming to significantly enhance patient care and operational efficiency.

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
The system utilizes a hybrid architecture with a React frontend, an Express API backend, and dedicated Python FastAPI services for LLM inference, clinical AI, vision analysis, and ML predictions. API consistency is maintained via a centralized OpenAPI specification and a generated React client, with AI requests proxied through Express.

## UI/UX and Design
The frontend features a Swiss minimalist design with a pastel color palette and clear sidebar navigation. A mobile Progressive Web App (PWA) offers offline capabilities and an optimized mobile user experience.

## Feature Specifications
- **Comprehensive Modules**: Includes Dashboard, Patient Management, OPD & IPD, Pathology LIS, Radiology, Operation Theater, Appointments, HR, Inventory, Pharmacy, Billing, Finance, Government ID & Case System, Referral Management, Blood Bank Management, Fleet & Ambulance Management, and Duty Roster Management.
- **Finance Module**: Full-featured financial management with dashboards, Chart of Accounts, Journal Entries (maker-checker), Financial Reports, Supplier/Purchase/Payment management, Payroll, GST, TDS, Fixed Assets, Budgeting, Bank Reconciliation, Corporate Clients, and AI Insights.
- **AI Integration**: A central AI Hub provides unified access to MedGemma (AI-service), ML service, and Vision service, offering diagnosis assist, SOAP generation, consent management, drug interaction checks, grievance classification, predictive analytics (readmission, no-show, fraud), and image analysis (wound measurement, OCR). All AI suggestions require human confirmation.
- **Dashboard Management Module**: A standalone module for creating, designing, rendering, and assigning dashboards. Features include a drag-and-drop designer with undo/redo, breakpoint preview, AI widget suggestions, and personalization options. It also includes a "Widget Builder" for custom widget creation via a wizard, allowing users to select visualization types, data sources, and apply filters.
- **Real-Time Dashboard Data Integration**: Employs a 3-tier strategy for live widget data: critical data via Socket.IO, medium-priority data via Server-Sent Events (SSE) on database changes, and slow-changing data via smart polling with configurable intervals.
- **Centralized Billing Policy**: All payments are exclusively handled through the Billing module, with other modules redirecting for actual payments and enforcing payment gates.
- **Authentication & Authorization**: JWT-based authentication with a 22-role RBAC system, branch scoping, and server-side session management. The user_roles table carries a `branch_ids` array to scope a role assignment to specific branches; if both `branch_id` and `branch_ids` are NULL the assignment grants access to all branches. A one-time backfill (`artifacts/api-server/src/services/rbac/branch-backfill.ts`) sets `branch_ids` from `auth_users.branch_id` for any existing user-role row that has no explicit scope. It runs automatically after RBAC bootstrap on server start; it is idempotent and skips rows that already have a scope or whose user has no primary branch. To re-run manually: `pnpm --filter @workspace/api-server exec tsx src/scripts/backfill-user-role-branches.ts` (or call `backfillUserRoleBranches()` from any boot path). Permission caches are invalidated automatically when rows are updated.
- **Enterprise Multi-Branch Geography Hierarchy**: Managed through a dedicated settings interface.
- **Vision Analysis Service**: A Python FastAPI microservice provides local computer vision for tasks like wound analysis, document OCR, and vital signs extraction.
- **ML Prediction Service**: A Python FastAPI microservice runs 10 local ML models for clinical and operational predictions (e.g., readmission, no-show, revenue).
- **Vendor Portal Add-on (Inventory Module)**: Full vendor-facing portal with separate JWT auth (`inv_vendor_portal_users` table), QR code generation, dispatch note management, and GRN scanning. Demo vendor: rajesh@medsupply.in / vendor123 (Vendor Admin for MedSupply India). Portal tables bootstrapped at server startup via `bootstrapVendorPortalTables()`. Routes at `/vendor-portal/*` with dedicated login at `/vendor-portal/login`. App routing uses wouter `/*?` wildcard for all vendor-portal sub-paths. Key tables: `inv_qr_templates` (label templates with field configs), `inv_vendor_qr_batches` (generated QR batches with embedded QR codes in JSONB), `inv_vendor_dispatch_notes`, `inv_qr_scan_logs`. QR generation flow: PO list -> PO detail -> Generate QR wizard (4 steps: select item, fill dispatch details, preview, generate & download). Backend API returns snake_case for all vendor portal responses via `poToSnake()` helper.
- **Shortage-Based Auto-Indent System**: Automates indent generation based on stock shortage analysis per branch, with a verification step before creating draft indents.
- **Inventory AI Engine**: 8-zone AI system (demand_forecast, anomaly_detection, indent_validation, vendor_scoring, nl_query, daily_narrative, drug_interaction, expiry_risk) with org-level master switch, per-zone toggles, and branch-level overrides. Settings stored in `inv_ai_settings` table. Backend routes at `/api/inventory/ai/*`. Frontend panels: `AiSettingsPanel.tsx` (toggle management) and `AiInsightsPanel.tsx` (NL query, daily briefing, zone status). AI calls proxied through Python FastAPI AI service at port 8000 using OpenAI integration.

# External Dependencies

- **AI Provider**: OpenAI (via Replit AI Integrations)
- **PDF Generation**: `pdfkit`, `bwip-js`
- **Authentication**: `bcryptjs`, `jsonwebtoken`
- **QR Code Generation**: `qrcode`, `qrcode.react`, `@zxing/library`
- **SMS Integration**: Twilio
- **UI Components**: `react-colorful`
- **Branding / Appearance Persistence**: Branding (theme colors, brand name/tagline, logo, favicon, sidebar variant, density, etc.) auto-saves with no Save button. Changes are written immediately to `localStorage` and debounced-synced to the server (`PUT /api/branding`, 600ms). Stored server-side in `branding_settings` (`lib/db/src/schema/branding.ts`) at three scopes: `organization` (one row, `scope_id=NULL`), `branch` (per-branch), `user` (per-user). Effective theme = org < branch < user, with optional org/branch locks (`PUT /api/branding/lock`). Server validates the spec with a strict Zod whitelist that blocks unknown keys, enforces hex-color regex, caps logo/favicon data URLs at ~525KB, and only accepts `data:image/(png|jpeg|svg+xml|webp|...)` URLs to prevent CSS/script injection. Permissions: org_admin/super_admin for org scope; branch_admin/admin/org_admin for branch scope; any user for own user scope. On login the frontend `AppearanceContext` calls `GET /api/branding` and merges server values into local cache so the brand follows the user across devices/browsers. Other screens consume branding via `useBranding()` (returns `{ brandName, brandTagline, logoDataUrl, faviconDataUrl, primaryColor, accentColor, ... }`). Uniqueness on `(scope, COALESCE(scope_id, -1))` is enforced by a raw SQL expression index because Postgres treats NULLs as distinct in normal unique indexes.
  - **Pre-auth branding**: `GET /api/branding/public` is unauthenticated and returns ONLY the org-scope public fields (brandName, brandTagline, logoDataUrl, faviconDataUrl, primary, accent, mode) so the Login page (`Login.tsx`) and favicon render the customer's brand before sign-in. Cached client-side via 60s `Cache-Control`.
  - **Branded printing**: `TranslatePrintButton` injects a brand header (logo + name + tagline, accented with primary color) into every print window. Server-side lab PDFs (`labReportPdf.ts`) load org branding from DB at generation time and render the logo + brand name + tagline in the report header/footer (PNG/JPEG only — SVG data URLs cannot be embedded by pdfkit). Falls back to MedCore defaults if no org branding row exists.
  - **Logo upload UX**: `SettingsAppearance.handleLogo` auto-downscales raster images to 256px (logo) / 64px (favicon) via `createImageBitmap` + canvas before upload, accepts up to 5MB raw input, surfaces a final hard cap at ~520KB encoded with a clear message, and watches `syncStatus` to show a toast + inline "Saving / Saved / Save failed" indicator when the server-side persistence fails. `branding-api.saveBrandingScope` now returns `{ ok, error }` extracted from server Zod issues.
- **i18n**: `i18next`, `react-i18next`, `i18next-browser-languagedetector` for in-app multi-language support (English + Hindi pilot). User preference stored in `localStorage` under `hims_language`. `LanguageSwitcher` component is available in the sidebar (and on the login screen). For printed documents, the default print language remains English; the `TranslatePrintButton` component opens a dialog letting the user optionally translate any rendered HTML into one of 11 Indian languages (Hindi, Telugu, Tamil, Malayalam, Kannada, Odia, Bengali, Marathi, Gujarati, Punjabi, Urdu) via `POST /api/translate`. The translate route (`artifacts/api-server/src/routes/translate.ts`) is auth-required, enforces a 50k character input cap and language whitelist, and calls OpenAI through the Replit AI Integrations proxy (`AI_INTEGRATIONS_OPENAI_*`). Translated HTML is sanitized client-side with `dompurify` (scripts, styles, event handlers, iframes, links, base, meta, etc. stripped) before being rendered into a `noopener,noreferrer` print popup.