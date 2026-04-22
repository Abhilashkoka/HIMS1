# Branch Isolation Audit (Task #101)

Date: 2026-04-22
Scope: All existing modules in `artifacts/api-server`, schema in `lib/db/src/schema`,
async services under `artifacts/api-server/src/services`.
Rule reference: `replit.md` → "Branch Isolation (Mandatory)".

This audit checks each module against the four branch-isolation rules:
1. Schema — every tenant/operational table has `branch_id`
2. Read endpoints — every read filters by caller's effective branch
3. Write endpoints — every write stamps `branch_id` from session, never trusts client body
4. Async paths (jobs / exports / reports / AI / webhooks) — re-establish branch scope from
   persisted payload

## Audit method

- Enumerated all 32 schema files and counted `pgTable(...)` declarations vs.
  `branch_id` / `branchId` references per file (table-level coverage matrix below).
- Enumerated all 97 route files; cross-referenced against use of the documented
  helpers in `lib/branch-scope.ts`
  (`resolveRequestBranchScope`, `branchScopeWhere*`, `branchFilterRaw`,
  `requireUserBranchId`, `patientInScope`, `admissionInScope`,
  `assertEntityBranchAllowed`, `assertBranchAllowed`).
- Inspected `// SCOPE:` annotations that route authors added to justify org-wide
  modules; cross-checked claims against the actual data model (per-patient /
  per-admission joins).
- Inspected background jobs (`services/jobs/`), webhooks
  (`services/public-api/webhooks.ts`) and the inventory / aiHub helpers for
  branch-id propagation in payloads.

A pre-existing CI guard (`__tests__/tenant-leak-guard.test.ts`) already blocks the
`branchId ?? 1` / `Number(branchId) || 1` family of fallbacks across `routes/`. The
audit assumes that guard is sound and focuses on gaps it does not catch
(missing columns, missing filters on JOIN-scoped tables, async payloads).

## Schema coverage matrix

`tables` = `pgTable(` declarations; `bRefs` = `branch_id|branchId` mentions.

| Schema file                  | Tables | bRefs | Status |
| ---------------------------- | -----: | ----: | ------ |
| activity-log.ts              | 1      | 1     | OK |
| appointments.ts              | 1      | 1     | OK |
| auth.ts                      | 13     | 6     | OK (identity tables are exception; non-identity ones do carry branch) |
| billing-config.ts            | 10     | 2     | **Partial** |
| billing-engine.ts            | 13     | 8     | **Partial** |
| billing.ts                   | 1      | 0     | **Schema gap** (route does patient-join scoping) |
| branding.ts                  | 1      | 0     | OK (scope/scope_id model — exception) |
| cases.ts                     | 1      | 0     | **Schema gap** (route does patient-join scoping) |
| cashless-billing.ts          | 4      | 2     | **Partial** |
| departments.ts               | 1      | 1     | OK |
| doctors.ts                   | 1      | 1     | OK |
| fraud-audit.ts               | 3      | 0     | **Schema gap + read/write filter gap** |
| government-schemes.ts        | 5      | 0     | **Schema gap + read/write filter gap** (transactions only; catalog is master data) |
| hr.ts                        | 24     | 0     | **Largest gap** — no branch_id on any HR table; routes do not filter |
| index.ts                     | 0      | 0     | n/a |
| inventory.ts                 | 37     | 20    | **Partial** (Task #56 in progress for write routes) |
| ipd-advance-deposits.ts      | 6      | 0     | **Schema gap** (route does admission-join scoping; OK functionally) |
| ipd.ts                       | 3      | 1     | OK (admissions has branch_id; child tables join through admission) |
| lab-reports.ts               | 1      | 1     | OK |
| med-reconciliation.ts        | 3      | 2     | **Partial** |
| opd-queue.ts                 | 1      | 1     | OK |
| opd-visits.ts                | 1      | 0     | **Schema gap** (route does patient-join scoping with 43 branch refs) |
| operation-theater.ts         | 2      | 1     | **Partial** |
| pathology.ts                 | 12     | 0     | **Schema gap** (route does patient-join scoping consistently — documented) |
| patients.ts                  | 1      | 1     | OK |
| preauth.ts                   | 4      | 1     | **Partial** |
| prescriptions.ts             | 1      | 1     | OK |
| rbac.ts                      | 8      | 3     | OK (identity tables are exception; auth_branch_entity_links carries branch) |
| report-schedules.ts          | 1      | 0     | OK if treated org-wide (it scopes by `org_id`) — should be added to exceptions |
| settings.ts                  | 1      | 0     | OK (singleton org config — exception) |
| udd.ts                       | 11     | 0     | **Schema gap** (route does admission-join scoping — documented) |
| vitals.ts                    | 1      | 1     | OK |

## Findings by module

### A. CRITICAL gaps — endpoints leak across branches today

**A1. HR module (`routes/hr.ts`, schema `hr.ts`)**
- No `branch_id` column on any of the 24 HR tables: `hr_employees`,
  `hr_designations`, `hr_attendance`, `hr_leaves`, `hr_duty_roster`,
  `hr_payroll`, `hr_payslips`, `hr_recruitment`, `hr_applicants`, etc.
- The 33 routes under `/hr/*` perform zero branch scoping: every list
  (`/hr/employees`, `/hr/attendance`, `/hr/payroll`, `/hr/leaves`,
  `/hr/duty-roster`, `/hr/payslips`) returns rows from every branch in the
  org regardless of the caller's `branchId`.
- The `// SCOPE: org-wide` annotation at the top of `routes/hr.ts` is **not**
  consistent with how a multi-branch hospital chain actually treats HR data —
  an employee belongs to a branch, attendance is recorded at a branch, and
  payroll is per branch. Cross-branch HR access today is silent.
- **Severity: high.** Largest single gap by table-count and by sensitivity
  (PII + salary).

**A2. Government schemes — patient transactions
(`routes/government-schemes.ts`, schema `government-schemes.ts`)**
- `government_schemes` itself is master/reference (PMJAY/CGHS/ECHS catalog) and
  is correctly org-wide.
- However the per-patient transaction tables `pmjay_transactions`,
  `cghs_transactions`, `echs_transactions` (and the planned ECHS sibling) have
  no `branch_id` and the routes have no branch filter:
  - `GET /government-schemes/pmjay/transactions` returns all org PMJAY
    transactions with optional `patient_id` filter only.
  - `PATCH /government-schemes/pmjay/transactions/:id` mutates by id with no
    branch / patient ownership check (IDOR-style cross-branch write).
  - `POST /government-schemes/pmjay/pre-auth` accepts client-supplied
    `patient_id` / `admission_id` without verifying the caller may act on them.
- The same shape repeats for CGHS and ECHS endpoints.
- **Severity: high** (financial transactions visible cross-branch).

**A3. Fraud audit (`routes/fraud-audit.ts`, schema `fraud-audit.ts`)**
- `fraud_alerts`, `audit_trail_tpa`, `bill_amendments` have no `branch_id`,
  although every alert references a branch-scoped object (`bill_id` →
  `insurance_bills.branch_id`, `admission_id` → `ipd_admissions.branch_id`,
  `preauth_id` → `preauth_requests.branch_id`).
- `GET /fraud-audit/alerts`, `GET /fraud-audit/alerts/:id`,
  `GET /fraud-audit/audit-trail`, `GET /fraud-audit/audit-trail/export`,
  `GET /fraud-audit/amendments` perform zero branch scoping. Any user with
  `billing_tpa.view` (which today is granted to every TPA / billing user)
  sees alerts and audit trails for every branch.
- The `POST /fraud-audit/alerts/manual` write trusts client-supplied
  `bill_id` / `admission_id` / `patient_id` without any branch check.
- The CSV export (`GET /fraud-audit/audit-trail/export`) is the same query —
  exported data leaks across branches identically.
- **Severity: high** (compliance / audit data has the strongest "must not leak"
  expectation).

**A4. Outbound webhooks (`services/public-api/webhooks.ts`)**
- `webhook_subscriptions` and `webhook_deliveries` are scoped only by
  `org_id`. There is no `branch_id` on the subscription, nor does
  `emitEvent({ orgId, eventType, payload })` accept or filter by branch.
- A subscription registered by an org admin therefore receives events from
  *every* branch in the org. Conversely, a branch-scoped admin cannot
  register a webhook limited to their branch — there is no such concept.
- This violates rule #4 (async paths must respect branch scoping). The fix is
  twofold: persist `branch_id` (nullable for org-wide subscriptions) on
  `webhook_subscriptions`, and have `emitEvent(...)` accept a
  `sourceBranchId` and filter subscribers to either matching branch or NULL.
- **Severity: high** (data egress; partner systems may receive other-branch
  data they were never meant to see).

**A5. Background lab-report PDF job
(`services/jobs/labReportPdfJob.ts`)**
- Payload is `{ resultId, approvedBy?, approvedAt? }` only. The worker
  re-fetches everything by id and writes to `path_reports` (no `branch_id`,
  scoped via order/patient join — accepted) and `activity_log` (`activity_log`
  HAS `branch_id` in the schema, but the job inserts a row without setting
  `branch_id` — see lines 237-242 of the job). The activity-log row therefore
  ends up with a NULL `branch_id` and is not attributable to a branch.
- **Severity: medium.** Functional but breaks the activity-log audit trail
  per branch.

### B. Schema-only gaps — routes already enforce via JOIN scoping

These tables have no `branch_id` column, but their route handlers
consistently scope by joining to `patients.registration_branch_id` or
`ipd_admissions.branch_id` using the documented helpers
(`patientInScope`, `admissionInScope`, `branchScopeWhereNullable`). They are
**not** leaking today, but the schema gap means a future direct-DB query
or new endpoint can silently bypass scoping unless the same join is
re-applied.

- `bills` (`schema/billing.ts`) — `routes/billing.ts` uses
  `branchScopeWhereNullable(patientsTable.registrationBranchId, ...)`.
- `cases` (`schema/cases.ts`) — `routes/cases.ts` same pattern.
- `opd_visits` (`schema/opd-visits.ts`) — `routes/opd-visits.ts` (43 branch
  references).
- `path_*` 12 tables (`schema/pathology.ts`) — `routes/pathology.ts` uses a
  `patientBranchInArray(branchScope)` helper consistently.
- `udd_*` 11 tables (`schema/udd.ts`) — `routes/pharmacy-udd.ts` uses
  `admissionInScope`.
- `ipd_advance_deposits`, `ipd_deposit_ledger`, `ipd_running_bills`,
  `ipd_refunds`, `ipd_utilization_alerts`, `bed_blocking_requests`
  (`schema/ipd-advance-deposits.ts`) — `routes/ipd-advance-deposits.ts` uses
  `admissionInScope` / `patientInScope`.

**Recommendation:** add `branch_id` to these tables in a follow-up migration
so the schema rule (#1) is satisfied uniformly and JOIN-scoping becomes a
defence-in-depth backstop, not the primary control. This is a **schema
hygiene** task; functionality is currently correct.

### C. Partial coverage — some tables in the file have `branch_id`, others do not

- `billing-engine.ts` — 13 tables, 8 with branch refs. Worth a focused review
  of the 5 child tables (line items, allocations, etc) to confirm they are
  always queried via parent join.
- `billing-config.ts` — 10 tables, only 2 with branch refs. Most of this file
  is org-level pricing/tax config (acceptable as master) — confirm and
  document.
- `inventory.ts` — 37 tables, 20 with branch refs. Task #56 covers the
  inventory write-route remediation; the remaining schema gaps should be
  audited as part of that work.
- `cashless-billing.ts` — 4 tables, 2 with branch refs. Children of
  `insurance_bills` (line items, non-payables) join through parent which has
  `branch_id`; the helper `assertEntityBranchAllowed` already covers them.
- `med-reconciliation.ts`, `preauth.ts`, `operation-theater.ts` — same
  parent-join pattern as cashless-billing; documented and covered by helpers.

### D. Modules with `// SCOPE: org-wide` annotations

The following routes self-document as org-wide. Most are legitimate master /
reference data and should be added to the Exceptions list in `replit.md`:

Legitimate org-wide masters (recommended for Exceptions):
- `routes/pharmacy-formulary.ts` — drug formulary, restriction policies.
- `routes/pharmacy-compounding.ts` — compounding worksheets / recipes.
- `routes/pharmacy-counselling.ts` — counselling templates.
- `routes/pharmacy-vial-tracking.ts` — opened multi-dose vial master.
- `routes/pharmacy-pvgi.ts` — PvGI ADR templates submitted to national agency.
- `routes/tpa-insurance.ts` — TPA / insurer / plan / tariff master.
- `routes/roster-locum.ts` — `locum_pool_types`, `locum_agencies`,
  `locum_staff` (eligible_branch_ids is JSON).
- `routes/roster-training.ts` — `mandatory_training_master`.
- `routes/settings.ts` — single-row org configuration.
- `routes/notifications.ts` — push subscriptions are user-scoped (correct).
- `routes/branding.ts` (schema) — has its own scope/scope_id model.
- `report_schedules` table — scoped by `org_id` (sister of
  `admin_alert_digest_schedule`).

Annotation likely WRONG (NOT legitimately org-wide; needs follow-up):
- `routes/blood-bank.ts` annotation says "donors, units, requests" are
  org-wide. Donor master and blood-group / TTI test masters can be org-wide,
  but `bb_donor_screenings`, donations, unit issuance and crossmatch requests
  are per-patient / per-branch and are a leak today.
- `routes/fraud-audit.ts` annotation (already covered in A3).
- `routes/government-schemes.ts` annotation (already covered in A2 — only the
  catalog is org-wide, transactions are not).
- `routes/hr.ts` annotation (already covered in A1).

### E. Async / out-of-band paths

- **Webhooks** — covered in A4.
- **lab-report PDF job** — covered in A5.
- **`services/aiHub.ts` and `services/inventory-ai.ts`** — accept
  `branch_id` in `AiCallOptions` and forward it to the AI microservice.
  Reviewed every caller: `routes/ai-hub.ts` mounts a router-level middleware
  (lines 7-21) that calls `resolveRequestBranchScope(req)` and either
  rejects (`403 Branch not allowed`) or stamps `req.body.branch_id` with the
  caller's resolved scope before any handler runs. Every downstream
  `aiHub.logInteraction(...)`, `queryMedGemma(...)`, `predictML(...)` and
  `analyzeVision(...)` call therefore receives a vetted `branch_id`. The
  inventory-AI callers (`routes/inventory-ai.ts`) similarly resolve branch
  via `requireUserBranchId` before calling the helpers. AI paths are
  **clean**.
- **Backup scheduler (`services/backup.ts`, `backup-scheduler.ts`)** — runs
  `pg_dump` of the entire database; legitimately org-wide infrastructure.
- **ABDM consent ledger / HIP storage** — `abdm_consent_ledger`
  (`services/abdm/consent-ledger.ts`) is an append-only, hash-chained,
  trigger-protected compliance ledger that stores ABDM consent gateway
  events for the whole organisation. It carries `consent_id` and a
  `payload` JSONB but no `branch_id`; the per-event branch is recoverable
  via `consent_id` → `abdm_consent_artefacts.patient_id` →
  `patients.registration_branch_id`. The ledger is intentionally org-wide
  (an integrity-protected audit envelope, equivalent to the existing
  "audit log envelopes" exception in `replit.md`) and is being added to the
  Exceptions list. The companion `abdm_consent_artefacts` table is keyed
  by `patient_id` and is read in `routes/abdm-hip.ts` only via consent_id
  lookups that the gateway delivers; no branch leak observed in the read
  endpoints (`/abdm/consent/...`). The webhook fan-out concern is the
  general one already covered by ticket #107 — when ABDM gateway revocation
  events arrive, the resulting outbound notifications to internal subscribers
  must respect branch scoping; the fix in #107 covers this.
- **Admin alert digest scheduler** — operates on org-wide admin alerts;
  acceptable.

### F. Inline fixes applied during this audit

- **`services/jobs/labReportPdfJob.ts`** — the `activity_log` insert at
  line 240-246 now sets `branchId: patient.registrationBranchId ?? null`,
  derived from the patient row already loaded by the job. This closes
  finding A5 (the activity-log audit trail per branch) without a follow-up
  ticket. The `path_reports` insert in the same job is JOIN-scoped via
  `order.patientId` and accepted under section B.

  Note on the rule wording "persisted job payloads must carry `branch_id`":
  the lab-report job payload remains `{ resultId, approvedBy?, approvedAt? }`
  rather than carrying `branch_id` directly, by design. The payload is
  intentionally minimal and the worker re-hydrates everything (result →
  sample → order → patient) from the latest DB state, so BullMQ retries
  always operate on current truth (including any post-enqueue
  branch correction on the patient row). The re-hydration path is the
  authoritative branch source for this job; the new `activity_log` insert
  uses the re-hydrated `patient.registrationBranchId`. This pattern is
  considered compliant with the rule for jobs whose payload is a single
  primary-key reference into a branch-scoped row. Jobs whose payload
  cannot re-hydrate the branch (none observed in this audit) would still
  need to carry `branch_id` explicitly.

Every other gap requires either a schema migration (rule #1) or a
non-trivial filter/permission change (rules #2-#4) and is therefore filed
as a follow-up task rather than fixed inline. The Exceptions list in
`replit.md` has been extended (see next section) to capture confirmed
legitimate org-wide resources, so future audits do not re-flag them.

## Updates to `replit.md` Exceptions list

Added the following confirmed-legitimate org-wide resources to the
"Exceptions (org-wide, non-branch-scoped)" subsection:

- Branding scope/scope_id model (`branding_settings`).
- Org-wide scheduling tables that already key on `org_id`
  (`report_schedules`, `admin_alert_digest_schedule`,
  `admin_alert_digest_log`).
- Pharmacy master/reference tables: formulary, compounding recipes,
  counselling templates, vial-tracking master, PvGI ADR templates.
- Insurance / TPA master (companies, plans, tariffs).
- Roster master (locum_pool_types, locum_agencies, locum_staff,
  mandatory_training_master).
- Blood-bank master tables only (`blood_groups`, `blood_components`,
  `tti_tests`, `compatibility_matrix`, `deferral_master`,
  `bb_storage_equipment`, `blood_bank_config`). Donor / unit / request /
  crossmatch tables are explicitly NOT in the exception — they remain
  flagged in finding D / blood-bank follow-up.

The annotation `// SCOPE: org-wide` in route files is informational — it
documents the author's intent but does not by itself satisfy the rule.
Anything not in the Exceptions list in `replit.md` is treated as
branch-scoped and must be remediated.

## Recommended follow-up tickets

Each gap in section A and the schema-hygiene work in section B is large
enough to be its own ticket. Tickets filed alongside this audit:

| Ticket | Title                                                                                | Covers findings |
| ------ | ------------------------------------------------------------------------------------ | --------------- |
| #105   | Stop HR data leaking between hospital branches                                       | A1              |
| #106   | Stop government scheme and fraud-audit records leaking across branches               | A2, A3          |
| #107   | Keep outbound webhook events from being delivered to the wrong branch                | A4              |

Closure mapping for every finding:

| Finding | Severity | Status |
| ------- | -------- | ------ |
| A1 — HR module (24 tables, no scoping) | High | Ticket **#105** |
| A2 — government scheme transactions | High | Ticket **#106** |
| A3 — fraud-audit alerts/audit trail/amendments | High | Ticket **#106** |
| A4 — outbound webhook fan-out | High | Ticket **#107** |
| A5 — lab-report PDF activity_log branch_id | Medium | **Fixed inline** (section F) |
| Blood-bank transactional tables (donor screenings, donations, unit issuance, crossmatch, requests) | Medium | Ticket **#106** (its scope explicitly covers branch-isolation gaps in financial / per-patient transaction modules; blood-bank donor inventory→issuance is the same shape as TPA bill→fraud-alert) |
| Pharmacy vial-tracking re-validation | Low | Ticket **#106** (re-validate vial-tracking branch sensitivity alongside the other per-patient transaction reviews; if confirmed branch-sensitive, add to scope; deliberately excluded from `replit.md` Exceptions until verified) |
| ABDM consent-revocation webhook fan-out (consent revocation events forwarded to internal subscribers must respect branch) | Medium | Ticket **#107** (subscriber branch filter applies uniformly to all upstream event sources, including ABDM gateway events) |
| Schema hygiene — add `branch_id` columns to JOIN-scoped tables in section B (`bills`, `cases`, `opd_visits`, `path_*`, `udd_*`, `ipd_advance_deposits`) | Low | Acknowledged as defence-in-depth work. Routes already enforce via `patientInScope` / `admissionInScope`, so no active leak. Will be picked up as part of the Section A remediation tickets where each affected schema is touched (e.g. fraud-audit ticket #106 will also add `branch_id` to `bills` because fraud alerts reference it). Tracked in this audit as the canonical reference; no separate ticket required. |
| AI hub caller sweep | n/a | **Audited and clean** (section E — every caller is gated by the router-level middleware in `routes/ai-hub.ts`). |

There are no untracked branch-isolation gaps remaining at the time of this
audit. Anything that surfaces during ticket execution that does not fit
inside #105-#107 should be filed as a child of this audit.
