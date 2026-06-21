---
name: Physio e2e module toggle must key to the seeded org id
description: Why physio e2e specs that enable the module via module_toggles must use the seeded org id, not a hardcoded 1
---

Physio is a strict-toggle paid addon; the frontend `<ModuleGate>` renders a
"module unavailable" screen (no page-content testid) unless the module is enabled
for the caller's org. `routes/rbac.ts` resolves disabled modules against the
caller's REAL org (`getUserOrgId(req) ?? 1` → `disabledModulesForCaller(orgId,…)`,
purely from `module_toggles`, NOT from physio settings).

**Rule:** An e2e spec that seeds its own org/branch/user and enables physio via a
`module_toggles` row must key that row to the *seeded* `fixtures.orgId`, not a
hardcoded `1`.

**Why:** Older sibling specs (e.g. physio-bell-cross-page-persistence) hardcode
`VALUES (1, …)`. That only works in CI because the CI `hims_test` DB is freshly
pushed/empty, so the spec's first `auth_organizations` insert gets `id = 1` — the
seeded org and the hardcoded `1` coincide. On a populated LOCAL dev DB the seeded
org gets a high id while org 1 already exists, so the org-1 toggle is irrelevant,
`disabledModulesForCaller(realOrgId)` reports physio disabled, ModuleGate blocks
the page, and the `page-physio-*` testid never mounts. Both the new spec AND the
hardcoded sibling fail identically locally for this reason.

**How to apply:** Insert the toggle for `fixtures.orgId` (covers both: in CI it
IS 1; locally it's the real high id). Optionally also upsert org 1 as a
belt-and-suspenders for the `getUserOrgId → null → fallback 1` path. Clean up only
the per-org row in teardown (id !== 1), leaving any pre-existing org-1 row alone.
The `getPhysioSettings` 42703 missing-column error in api-server dev logs is a
red herring — it's the scheduler tick, not the module-gate path.
