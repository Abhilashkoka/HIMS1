---
name: tenant-leak guard CI test pre-existing failure
description: Why api-server tenant-leak-guard.test.ts "CI" scan fails on a clean checkout, and what is actually wired into CI.
---

The `tenant-leak guard (CI)` describe in
`artifacts/api-server/src/__tests__/tenant-leak-guard.test.ts` scans every
file under `src/routes/` for the `org_id ?? 1` / `|| 1` / hardcoded
`VALUES (1, ...)` leak family and **fails on a clean checkout** — there is a
large pre-existing backlog (~71 forbidden patterns, mostly `org_id ?? 1` in
VC / MCH / physio **clinical** routes, e.g. `routes/vc/subscriptions.ts`).

**Why it doesn't break the build:** this test file is NOT part of CI. CI for
this artifact runs only branch-isolation tests + typecheck. So the scan can
stay red without gating merges.

**How to apply:**
- When you touch tenant-scope / org plumbing and run this file, expect that
  one `CI` test to fail with the ~71-finding list. Don't treat it as caused by
  your change. Verify your change is neutral by confirming the finding count is
  unchanged and that none of the new findings carry your rule name.
- The `scanContent` / `parseAllowance` unit-test describes in the same file DO
  pass and are the right place to add coverage for new guard rules.
- Clearing the backlog (fixing the clinical-route `?? 1` sites) is the way to
  make the scan green; it's tracked as a separate follow-up, not part of the
  admin-API hardcoded-org work.
