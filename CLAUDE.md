# HIMS1 — Context for Claude

Repo: `github.com/Abhilashkoka/HIMS1` · Hospital Information Management System (ASMI ONE) · built largely on Replit with the Replit Agent.
Last reviewed: 2026-12-05 (HEAD `b44ffde`, 2026-08-06).

## Must-read in-repo docs
| File | What it holds |
|---|---|
| `replit.md` | Architecture + feature overview (most complete summary) |
| `.replit-agent-instructions.md` | **Hard RBAC rules** — follow for every new route/page |
| `artifacts/api-server/src/templates/NEW_MODULE_GUIDE.md` | Step-by-step new-module recipe |
| `.agents/memory/MEMORY.md` (+ 50 notes) | Known pitfalls, DB drift, test quirks — check before debugging |
| `RUN_LOCALLY.md` | Prereqs, env vars, ports, local setup |
| `docs/` | Branch-isolation audit, DnD a11y audit, payments sandbox runbook |
| `attached_assets/` | ~120 original build prompts / specs per module (DB tables + workflows). Treat as spec history, not code |

## Stack
- **Monorepo**: pnpm 10 workspaces (`artifacts/*`, `lib/*`, `scripts`). Use pnpm only. `minimumReleaseAge: 1440` — don't disable.
- **Backend**: Node 24, Express 5, Drizzle ORM, PostgreSQL 16 + pgvector, built with esbuild (`build.mjs`).
- **Frontend**: React 19 + Vite 7, wouter, TanStack Query, shadcn/ui, Tailwind 4, Recharts, i18next (EN + HI). PWA with service worker.
- **AI/ML sidecars**: Python 3.12 FastAPI.
- **Codegen**: OpenAPI (`lib/api-spec/openapi.yaml`) → Orval → `lib/api-client-react` (hooks) + `lib/api-zod` (schemas).
- Realtime: Socket.IO + SSE. Queue: BullMQ or in-memory. Cache: Redis or Map. OTel telemetry.

## Layout
```
artifacts/
  api-server/      Express API — src/{routes(112), services, middleware, rbac, lib, fhir, realtime, __tests__(268)}
  hims/            React web app — src/{pages(117 + subfolders), components, hooks, config, lib}, e2e/ (Playwright)
  patient-app/     Expo / React Native patient app
  ai-service/      FastAPI — LLM (gpt-5 via Replit OpenAI proxy since 2026-08-05; "MedGemma" is a label), pgvector
  ml-service/      FastAPI — scikit-learn / XGBoost predictions
  vision-service/  FastAPI — OpenCV + Tesseract (eng/tel/hin), classical CV only
  optimizer/       FastAPI — duty-roster solver (PuLP / OR-Tools)
  physio-ai/       FastAPI — physio AI (port 8003), falls back to in-process rule engine
  mockup-sandbox/  Vite UI mockup playground
lib/
  db/              Drizzle schema (src/schema, 44 files) + SQL migrations (drizzle/0000–0037) + seed
  shared/          module-registry.ts (single source of module toggles), bill-purpose, AI model registry
  api-spec / api-zod / api-client-react
scripts/           one-off TS scripts (backfills, drift reconcile, runtime-DDL check, payments probe)
```

## Ports (defaults)
AI 8000 (env default 8090 — mismatch, see RUN_LOCALLY) · Optimizer 8001 · ML 8001/8002 · Vision 8002/8099 · Physio AI 8003. Check `RUN_LOCALLY.md` before assuming.

## Core rules (non-negotiable)
1. **RBAC on everything.** Route chain = `requireAuth, requireRbac(module, screen, tab, action), handler`.
   - Banned: `req.user.role ===`, `is_admin`, `requireRole`, `checkRole`, `requirePermission`, `requireWriteRole`.
   - Manifest first: `artifacts/api-server/src/rbac/manifests/<module>.manifest.ts` (auto-registers on boot; never insert into `rbac_*` tables by hand).
   - Frontend: wrap pages in `<ProtectedRoute module screen action="view">`; gate buttons with `can(m,s,t,action)` from `usePermission`.
   - Method → action: GET=view, POST=create, PUT/PATCH=edit, DELETE=delete, plus approve/reject/export/import/assign/disburse by path.
2. **Branch isolation by default.** New tables get `branch_id` FK (+ `org_id`). Use helpers in `api-server/src/lib/branch-scope.ts` (`resolveRequestBranchScope`, `branchScopeWhere`, …). Tenancy = Org → Entity → Branch.
3. **Module toggles** declared once in `lib/shared/src/module-registry.ts` → drives Settings list, sidebar, backend `moduleGate`, frontend `<ModuleGate>`. Precedence: branch > org > default. Addons (VC, Physio, MCH) default OFF, hidden even for admins.
4. **All payments go through Billing** (central payment engine; gateways Razorpay/Stripe/PayU/PhonePe, fail-closed when none configured).
5. **Schema changes = Drizzle migrations** in `lib/db/drizzle`. A `ddl-guard` check blocks new runtime DDL (shrink-only allowlist).
6. BIGINT ids parsed as JS `number` globally.
7. AI output always needs human confirmation.
8. Replit user prefs in `replit.md`: detailed explanations, iterative, **ask before major changes**.

## Modules (registry keys)
patients, opd, ipd, ot, pathology, radiology, blood_bank, doctors, pharmacy (≈20 sub-areas: formulary, UDD, LASA, high-alert, narcotics, crash cart, compounding, ADE, PvPI, ABDM e-Rx…), referral, vc, physio, mch, inventory (+ vendor portal, auto-indent, AI engine), fleet, duty_roster, hr, dashboard (designer + widget builder), billing (+ TPA/insurance, preauth, cashless, claims, gov schemes/PMJAY, fraud audit, IPD deposits), finance, crm (leads/accounts/pipelines/deals/campaigns/proposals/onboarding/partners/reports), settings.
Interop: FHIR R4 read API, ABDM HIP webhooks, ABHA, public API keys (`/v1/*`), outbound webhooks, DPDP consent ledger.

## API map (all mounted under `/api` in `app.ts`)
Routers mount with no prefix in `routes/index.ts`; each file defines full paths. Order matters: public routers → auth/admin → addon guards (`/vc`, `/physio`, `/mch`) → global `moduleGate` → everything else.
| Area | Route file(s) → path prefix (≈route count) |
|---|---|
| Auth | `auth` → `/auth/*` (login, refresh, logout, me, sessions, mfa/*, branches) |
| Admin / RBAC | `admin` → `/admin/{users,entities,geo}` (79) · `rbac` → `/admin/rbac`, `/rbac/modules`, `/auth/permissions` · `module-toggles`, `procedure-master` |
| Patients / OPD | `patients` `/patients` · `opd-*` → `/opd/{patients,appointments,queue,visits,consent,cdss,grievance,procedures,mlc,soap-notes,prescription-templates}` · `appointments`, `prescriptions`, `cases` |
| IPD / OT | `ipd` → `/ipd/{wards,beds,admissions}` · `ipd-advance-deposits` → `/ipd/{deposits,bed-blocking,running-bills}` · `operation-theater` → `/ot/*` |
| Diagnostics | `pathology` `/pathology/*` (38) · `radiology` `/radiology/*` (104) · `lab-reports` · `blood-bank` (98) |
| Pharmacy | `pharmacy` (POS, dispensing, Rx; 63) + 19 `pharmacy-*` files → `/pharmacy/<sub>` |
| Billing | `billing` `/bills` · `billing-engine` `/billing/engine|ot|radiology` (81) · `billing-config` `/billing/config|gate` · `health-checkup-billing` · `payments` `/payments/{intents,gateways,webhook-events}` |
| Insurance | `tpa-insurance` `/tpa/*` · `patient-insurance` · `preauth` · `cashless-billing` · `claim-submission` `/claims` · `accounts-receivable` `/ar/*` · `government-schemes` (PMJAY/CGHS/state) · `fraud-audit` · `tpa-reports` |
| Finance | `finance` `/finance/*` (97) · `financial-reports` · `budget` |
| Ops | `inventory` `/inventory/*` (251!) · `inventory-ai` · `vendor-portal` · `hr` `/hr/*` · `roster` + 13 `roster-*` → `/roster/*` · `fleet` `/fleet/*` · `referral` |
| Dashboards | `dashboard` `/dashboard/*` · `dashboard-mgmt` mounted at `/dashboards` |
| AI | `ai` `/ai/{embeddings,summarize}` · `ai-hub` `/ai/{opd,pharmacy,procedure}` · `ai-model-settings` · `translate` |
| CRM | `crm` `/crm/*` (121) |
| Addons (folders) | `routes/physio/` 21 files/132 routes · `routes/vc/` 20/81 · `routes/mch/` 2/46 (+ `physio-public`, `vc-public`, `vc-portal-auth-public`) |
| Interop / external | `fhir` `/fhir/*` · `abdm-hip` `/abdm/hip/*` · `abha` · `public-api` `/v1/*` + `/public-api/webhooks` (157) · `patient-portal` `/patient/*` · `health` `/healthz`, `/readyz` |

## Auth & branch flow
- `POST /api/auth/login` → access JWT (**8h**) + refresh JWT (**7d**, `jti`, rotated atomically) ; MFA (TOTP) path issues a 5-min challenge token → `/auth/mfa/login`.
- Server-side sessions (`auth_sessions`), **30-min idle timeout** kept alive by `/auth/heartbeat`; `tokenVersion` revokes tokens.
- JWT carries `orgId`, `role`, `branchId`, `entityRoles[{entity, role, branchIds|null}]`. Secret = `SESSION_SECRET` (dev fallback warns).
- Frontend stores token in `localStorage.hims_access_token`; `lib/authFetch.ts` and `lib/api-client-react/src/custom-fetch.ts` add **`X-Branch-Id`** header from `BranchContext` (`"all"` = no header).
- `requireRbac` (`middleware/require-permission.ts`) checks permission via `services/rbac/engine.ts` and sets `req.allowedBranchIds`; super_admin/org_admin = all branches, header narrows. **Note:** it hardcodes `ORG_ID_DEFAULT = 1`.
- Other auth stacks: `api-key.ts` (public `/v1`), `vendor-auth.ts` (vendor portal), `patient-portal-auth.ts`, `vc-public-token.ts`.

## Database
- ~316 Drizzle `pgTable` declarations in `lib/db/src/schema` (+ `crm/`). Some tables are still created by runtime bootstrap SQL in api-server services (`*-bootstrap.ts`) — being ratcheted down.
- **Tenancy**: `auth_organizations` → `auth_entities` → `auth_branches` (linked via `auth_branch_entity_links`); geo tables `geo_continents/countries/states/cities`; per-org config in `org_settings`.
- **Users/RBAC**: `auth_users`, `auth_sessions`, `auth_refresh_tokens`, `auth_user_entity_roles`; `rbac_modules/screens/tabs/actions`, `roles`, `permissions`, `user_roles`, `rbac_audit_logs`.
- **Clinical spine**: `patients` → `appointments` / `opd_visits` / `ipd_admissions` (`wards`, `beds`) → `prescriptions`, lab/radiology orders. `doctors`, `departments`.
- **Money spine**: `patient_bills` (central, in `schema/billing-engine.ts`; `org_id` unreliable) + `payment_receipts`; legacy `bills` (`schema/billing.ts`); gateway tables in `schema/payments.ts`.
- Migrations `lib/db/drizzle/0000–0037`; migrator runs only journal-listed files; baseline 0000 lags the TS schema.

## Frontend structure (`artifacts/hims/src`)
- `App.tsx`: wouter `<Switch>` with ~127 `<Route>`s, every page `lazy()`-loaded; `QueryClientProvider` + `AuthProvider` + `Layout`.
- `components/layout/`: `Layout`, `Sidebar` (nav + `MODULE_MAP` derived from module registry), `BranchSwitcher`, `EntitySwitcher`.
- `contexts/`: Auth, Branch, Entity, Appearance, DashboardRealtime, VendorAuth.
- `hooks/usePermission.ts` (`can()`), `components/ProtectedRoute.tsx`, `components/ModuleGate.tsx`.
- Module API clients in `lib/` (`physio-api.ts`, `mch-api.ts`, `crm/`…); generated hooks from `@workspace/api-client-react`.
- **Stale doc warning:** `.replit-agent-instructions.md` mentions `config/navConfig.ts` — it does not exist; nav lives in `Sidebar.tsx`.

## Environment variables (api-server)
- **Required/core**: `DATABASE_URL`, `SESSION_SECRET`, `NODE_ENV`, `PORT`, `CORS_ORIGINS` (required in prod), `TRUST_PROXY`, `PUBLIC_BASE_URL`.
- **AI**: `AI_INTEGRATIONS_OPENAI_API_KEY/BASE_URL`, `AI_SERVICE_URL`, `ML_SERVICE_URL`, `VISION_SERVICE_URL`, `OPTIMIZER_URL`, `PHYSIO_AI_URL`, `CRM_AI_ENABLED`.
- **Infra**: `REDIS_URL`, `DEFAULT_OBJECT_STORAGE_BUCKET_ID`, `PRIVATE_OBJECT_DIR`, `OTEL_*`, `LOG_LEVEL`, `BACKUP_*`, `DISABLE_RATE_LIMIT`.
- **ABDM**: `ABDM_MODE`, `ABDM_CLIENT_ID/SECRET`, `ABDM_HIP_ID`, `ABDM_GATEWAY_BASE_URL/TOKEN`, `ABDM_HIP_DEV_MODE`.
- **Payments**: `PAYMENT_GATE_ENABLED`, `PAYMENT_INTENT_EXPIRY_MINUTES`, `PAYMENT_RECONCILER_DISABLED`, `PHONEPE_SALT_INDEX*` (gateway keys mostly stored per-branch in DB).
- **VC**: `VC_TURN_*`, `VC_STUN_URL`, `TURN_*`, `VC_RECORDINGS_DIR`.
- Many `CRM_*_HOUR_UTC`, `WEBHOOK_*`, `PURGER_*` scheduler tunables. `MFA_ISSUER`, `MCH_SEED_DEMO`.

## Deployment
- Primary target: **Replit autoscale** deploy (`.replit` `[deployment]`); publish copies dev DB → prod (can time out; see memory note).
- GitHub `hims-deploy.yml`: on push to `main`, builds the HIMS bundle (cached) and uploads `hims-dist` artifact — build/package only.
- `index.ts` boot starts schedulers: backups, physio, payment reconciler, webhook flusher/purgers, shared-view digests, slow-query purgers.

## Current state (as of HEAD 2026-08-06)
- No commits since **6 Aug 2026** (~4 months idle).
- Last work: dependency CVE fixes (41), LLM upgraded gpt-4o → gpt-5, deploy DB-copy timeout docs.
- Jun–Jul work was mostly polish: admin webhook/purger alerts, shared-view audit history, undo toasts, keyboard DnD a11y, CRM renewal alerts, many e2e tests (Replit task numbers ~#1411–#1444).
- Feature breadth is very wide; depth/production-readiness per module unverified. Known open: tenant-leak backlog (~71 `?? 1` org fallbacks in clinical routes), migrate blocked at 0012 on old DBs, api-server typecheck error baseline.

## Commands
```bash
pnpm install
pnpm run typecheck            # libs (tsc --build) + artifacts
pnpm run build
pnpm run seed                 # lib/db/src/seed.ts
pnpm --filter @workspace/api-server run dev      # build + start
pnpm --filter @workspace/hims run dev            # Vite
pnpm --filter @workspace/hims run test           # Vitest
pnpm --filter @workspace/hims run test:e2e       # Playwright
pnpm --filter @workspace/api-server run test
pnpm --filter @workspace/db run migrate          # NOTE: blocked at 0012 on old dev DBs
```
CI: `.github/workflows/` — hims-tests (vitest + playwright), api-server-typecheck, api-branch-isolation, hims-deploy, cache-hit-rate. `hims` build also runs chunk/precache budget checks.

## Known gotchas (summary of `.agents/memory`)
- api-server `tsc` has a large pre-existing error baseline — judge only touched files; build libs first (stale `lib/db/dist` causes phantom TS2724).
- Dev DB drift is common (patients/opd_visits cols, org_settings physio_review_*, payment_receipts.bill_id). Truth = route SQL, not migration 0000.
- Inventory router: `requireAuth` only auto-applies to non-GET — add it on new GETs.
- Drizzle wraps pg error codes on `e.cause` (23505 checks).
- `patient_bills.org_id` unreliable — scope via joins.
- Physio needs both `module_toggles` AND `org_settings.physio_module_enabled`.
- E2E: SSE streams can starve the HTTP/1.1 pool; abort unused streams.
- Don't `pkill -f vite` in a tool shell (kills itself); use `fuser -k <port>`.
- Global `express.json(1mb)` 413s large bodies before route parsers.

## Owner context
Abhilash (founder, healthtech + branding). Prefers crisp answers, minimal design, pastel palette (matches app's Swiss-minimal pastel UI).
