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
The system employs a hybrid architecture with a React frontend, an Express API backend, and dedicated Python FastAPI services for LLM inference, clinical AI, vision analysis, and ML predictions. API consistency is maintained via a centralized OpenAPI specification and a generated React client, with AI requests proxied through Express.

## UI/UX and Design
The frontend features a Swiss minimalist design with a pastel color palette and clear sidebar navigation. A mobile Progressive Web App (PWA) offers offline capabilities and an optimized mobile user experience.

## Feature Specifications
- **Comprehensive Modules**: Includes Dashboard, Patient Management, OPD & IPD, Pathology LIS, Radiology, Operation Theater, Appointments, HR, Inventory, Pharmacy, Billing, Finance, Government ID & Case System, Referral Management, Blood Bank Management, Fleet & Ambulance Management, and Duty Roster Management.
- **Finance Module**: Full-featured financial management at `/finance` with 15 sub-tabs: Dashboard (KPIs, AR/AP summaries), Chart of Accounts (112 hospital-specific accounts in tree view), Journal Entries (maker-checker with post/reverse), Financial Reports (P&L, Balance Sheet, Trial Balance, Cash Flow, AR Ageing, Doctor/Dept Revenue), Suppliers, Purchase Invoices, Vendor Payments, Payroll (Indian statutory: PF/ESI/PT/TDS), GST (GSTR-3B, ITC), TDS (section-wise liability), Fixed Assets (SLM/WDV depreciation), Budget (quarterly), Bank Reconciliation, Corporate Clients, and AI Insights (revenue forecast, AR risk, cash flow forecast, budget advisory). Backend: `artifacts/api-server/src/routes/finance.ts` with 70+ endpoints and 15+ `fin_*` prefixed DB tables. Frontend: `artifacts/hims/src/pages/Finance.tsx`.
- **AI Integration**: Central AI Hub provides unified access to MedGemma (ai-service), ML service, and Vision service. Features include diagnosis assist, SOAP generation, consent management, drug interaction checks, grievance classification, predictive analytics (readmission, no-show, fraud), and image analysis (wound measurement, OCR). All AI suggestions are marked as DRAFTs requiring human confirmation.
- **Dashboard Management Module**: Standalone module at `/dashboard-management` with its own sidebar entry. Features: Registry (CRUD, clone, archive dashboards), Designer (full drag-drop canvas with 3-column layout: WidgetPalette | DesignerCanvas | ConfigPanel, undo/redo history via UndoRedoManager, breakpoint preview desktop/tablet/mobile, theme switcher, grid overlay toggle, keyboard shortcuts Ctrl+Z/Y/S/Delete/Escape, auto-save every 30s, AI widget suggestions, drag-from-palette drop, widget context menu with config/duplicate/lock/hide/delete), Renderer (live widget data display with auto-refresh via WidgetRenderer component), Assignment Manager (assign dashboards by role/user/department/branch), AI Generator (smart dashboard creation by role), and Personalise Mode (per-user layout overrides with hide/restore widgets, save/reset via `/api/dashboards/{id}/my-layout`). Backend: `artifacts/api-server/src/routes/dashboard-mgmt.ts` mounted at `/api/dashboards` with 7 `dash_*` tables, 50+ widget query engine functions across OPD/IPD/Finance/Pharmacy/Lab/HR/Cross-Module, 40+ API endpoints, WidgetDataCache class with per-widget TTLs (15s for real-time queues, 300s for slow-changing data), and seed data (50+ widgets, 8 pre-built dashboards). Frontend designer components: `artifacts/hims/src/components/dashboard/designer/` (DesignerCanvas, WidgetPalette, ConfigPanel with 4 tabs display/data/alerts/advanced and 7 field types, DesignerToolbar, GridOverlay, UndoRedoManager) and `artifacts/hims/src/components/dashboard/personalisation/` (PersonaliseMode, PersonaliseToolbar). Frontend widget system: 15 specialized widget components in `artifacts/hims/src/components/dashboard/widgets/` (KpiCard, KpiWithBreakdown, ScorecardGrid, BarChartWidget, LineChartWidget, GaugeWidget, DonutWithTable, AlertTableWidget, DataTableWidget, ProgressKpi, HorizontalBar, AnomalyFeed, AiNarrativeCard, AiForecastCard, NlQueryBox) with WidgetRenderer (`artifacts/hims/src/components/dashboard/WidgetRenderer.tsx`) using FORMAT_MAP dispatch and React.lazy loading. Auth enforced via `requireAuth` middleware with org_id scoping.
- **Custom Widget Builder**: Built into Dashboard Management as a "Widget Builder" tab. Users create custom widgets via a 4-step wizard: (1) Choose visualization type (KPI, bar, line, pie, donut, gauge, horizontal bar, table, scorecard), (2) Select data source from 16 allowlisted tables (patients, opd_visits, ipd_admissions, bills, doctors, departments, beds, wards, lab_orders, lab_results, medicines, pharmacy_dispenses, employees, attendance, referral_transactions, appointments) with metric column, aggregate function (count/sum/avg/min/max/count_distinct), optional group-by and date column, (3) Add filters, display config (title/prefix/suffix/color/thresholds), grid size, (4) Live preview with real data + save to library. Backend: `dash_custom_widgets` table with org_id/ownership scoping, `SAFE_TABLES` allowlist for SQL injection prevention, `sanitizeIdentifier()`, `buildCustomWidgetQuery/TrendQuery` parameterized query builders, dynamic `queryEngine` registration on save. CRUD endpoints: `GET/POST /api/dashboards/custom-widgets`, `PUT/DELETE /api/dashboards/custom-widgets/:id`, `GET /api/dashboards/custom-widgets/schema`, `POST /api/dashboards/custom-widgets/preview`. Saved widgets auto-appear in WidgetPalette. Frontend: `artifacts/hims/src/components/dashboard/WidgetBuilder.tsx`.
- **Real-Time Dashboard Data Integration**: 3-tier strategy for live widget data. Tier 1 (Socket.IO): critical widgets (MEWS alerts, OPD queue, bed occupancy) pushed every 10-15s via `/api/dashboards/ws`. Tier 2 (SSE): medium widgets (revenue, lab TAT, pharmacy stock) pushed on DB change via `/api/dashboards/sse/widgets`. Tier 3 (Smart Polling): slow-changing widgets (trends, finance, HR) with per-widget configurable intervals, jitter, and exponential backoff. Server files: `artifacts/api-server/src/realtime/` (socketServer.ts, sseRouter.ts, realtimeEmitter.ts, realtimeTriggers.ts, realtimeTierMap.ts). Client hooks: `artifacts/hims/src/hooks/` (useWidgetData.ts auto-selects tier, useSocketWidget.ts shared socket, useSseWidget.ts shared EventSource, usePollingWidget.ts visibility-aware). Context: `DashboardRealtimeContext.tsx`. UI: `RealtimeDashboardRenderer.tsx` with LiveWidget, `RealtimeIndicator.tsx` tier badges, `ConnectionStatusBar.tsx` reconnection status. Packages: socket.io (server), socket.io-client (client).
- **Centralized Billing Policy**: All payment collection is exclusively handled through the Billing module, with other modules providing read-only summaries and redirecting for actual payments. Backend enforces payment gates (HTTP 402) before advancing clinical workflows.
- **Authentication & Authorization**: JWT-based authentication with a 22-role RBAC system, branch scoping, and server-side session management.
- **Enterprise Multi-Branch Geography Hierarchy**: Managed through a dedicated settings interface with drill-down UI and CRUD endpoints.

## Vision Analysis Service
A Python FastAPI microservice (`artifacts/vision-service/`) provides local computer vision capabilities using OpenCV, scikit-image, and Tesseract OCR for tasks like wound analysis, document OCR, vital signs extraction, and ID scanning.

## ML Prediction Service
A Python FastAPI microservice runs 10 local ML models for clinical and operational predictions, including readmission, no-show, length of stay, deterioration, revenue, and fraud.

## Doctor Seed Data
64 medical doctors seeded across 30+ clinical departments with realistic Indian medical professional data. Each doctor has: name, specialization, phone, email, license number (AP/MC format), and OPD schedules (day-of-week, time slots, room assignments, consultation fees Rs. 400-1200). Seed is idempotent. File: `artifacts/api-server/src/seed/doctors-seed.ts`, auto-runs on startup from `index.ts`.

## Vendor Portal Add-on (Inventory Module)
Backend foundation for vendor-facing portal with QR code label generation and GRN scanning integration. Includes 5 new database tables (`inv_qr_templates`, `inv_vendor_portal_users`, `inv_vendor_qr_batches`, `inv_qr_scan_logs`, `inv_vendor_dispatch_notes`), separate JWT-based vendor auth middleware (`artifacts/api-server/src/middleware/vendor-auth.ts`), and vendor portal Express router (`artifacts/api-server/src/routes/vendor-portal.ts`). Hospital-side QR template CRUD and vendor user management endpoints are in the inventory router. Key features: QR template management, vendor invite/accept/login auth flow, QR batch generation with sticker count rules, label PDF generation (HTML-based), dispatch note management, and GRN QR scan validation with auto-population.

# External Dependencies

- **AI Provider**: OpenAI (via Replit AI Integrations)
- **PDF Generation**: `pdfkit`, `bwip-js`
- **Authentication**: `bcryptjs`, `jsonwebtoken`
- **QR Code Generation**: `qrcode` (server-side QR code generation for vendor labels), `qrcode.react` (vendor portal frontend QR label preview), `@zxing/library` (camera-based QR scanning), `react-colorful` (color picker for label designer)
- **SMS Integration**: Twilio

## Vendor Portal
A separate vendor-facing portal at `/vendor-portal` with its own auth context (vendor JWT stored in `vendor_portal_token` / `vendor_portal_user` localStorage keys, completely independent from hospital auth). Built as a route section within the HIMS web artifact.

### Pages & Routes
- `/vendor-portal/login` - Vendor login (email + password)
- `/vendor-portal/accept-invite` - Invite acceptance / account setup
- `/vendor-portal` - Dashboard (open POs, pending QR batches, dispatched today)
- `/vendor-portal/purchase-orders` - PO list with status filters and search
- `/vendor-portal/purchase-orders/:poId` - PO detail with line items
- `/vendor-portal/qr-generator/:poId/:lineItemId` - 4-step QR label generator (line item selection, dispatch details, live QR preview, generate & download)
- `/vendor-portal/dispatch-notes` - Create/manage dispatch notes with vehicle/driver info, invoice upload
- `/vendor-portal/profile` - View/edit vendor profile

### Key Files
- `artifacts/hims/src/contexts/VendorAuthContext.tsx` - Vendor auth provider & hooks
- `artifacts/hims/src/components/vendor-portal/VendorLayout.tsx` - Vendor portal layout
- `artifacts/hims/src/pages/vendor-portal/` - All vendor portal page components
- `artifacts/hims/src/App.tsx` - Routes vendor-portal paths before hospital auth check

### API Endpoints Expected (backend task)
All vendor portal API calls target `/api/vendor-portal/*` endpoints per the spec in `attached_assets/Pasted--HMIS-INVENTORY-MODULE-ADD-ON-PROM-*.txt`

## Inventory Vendor Portal Features (Hospital-Side)
- **QR Template Designer**: Drag-drop label builder for QR/barcode stickers. 3-column layout (toolbar/canvas/properties). Supports QR code, text, static text, divider, and logo elements. Settings include sticker count rules (per_batch/per_unit/custom), print format (A4/thermal/roll), GS1 compliance, and product category. File: `artifacts/hims/src/components/inventory/QrTemplateDesigner.tsx`. DB tables: `inv_qr_templates`, `inv_qr_scan_logs`.
- **Portal User Management**: Invite/manage vendor portal users within Vendor detail view (portal_users sub-tab). Supports admin/dispatcher/viewer roles, invite tokens, activate/deactivate. File: `artifacts/hims/src/components/inventory/PortalUsersPanel.tsx`. DB table: `inv_vendor_portal_users`.
- **GRN QR Scanner**: Camera-based QR code scanner integrated into GRN creation (both manual and PO-based flows). Uses `@zxing/library` with dynamic import. Validates scans (valid/duplicate/expired/po_mismatch), provides visual feedback, maintains scan log history, and auto-fills line items. File: `artifacts/hims/src/components/inventory/GrnQrScanner.tsx`.
- **API Routes**: CRUD for QR templates (`/api/inventory/qr-templates`), vendor portal users (`/api/inventory/vendors/:vendorId/portal-users`), and GRN scan logs (`/api/inventory/grn/:grnId/scan-logs`).

## Shortage-Based Auto-Indent System
Automated indent generation based on stock shortage analysis per branch, with a verification step before creating draft indents.
- **Shortage Analysis API**: `GET /api/inventory/shortage-analysis` returns items below reorder level grouped by branch with severity classification (critical/high/medium), suggested replenishment quantities (up to maxLevel), and estimated costs. Optionally filter by branchId.
- **Bulk Auto-Generate API**: `POST /api/inventory/indents/auto-generate-bulk` creates per-branch draft indents from verified shortage data. Validates item IDs against active items. Uses DB transaction for atomicity. Both endpoints require authentication.
- **Frontend Flow** (in Inventory > Indents tab > "Shortage Analysis" button):
  1. **Analysis View**: Shows branches with shortages, summary cards (total branches/items/critical/cost), per-branch expandable tables with severity badges, search/filter by severity
  2. **Verification View**: User selects branches, adjusts quantities, removes unwanted items, sets priority
  3. **Generation**: Creates draft indents per selected branch, which then go through the existing approval workflow (submit -> review -> approve/reject -> convert to PO)
