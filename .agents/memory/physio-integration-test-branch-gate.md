---
name: Physio integration tests need branch enablement
description: Why physio-ipd-orders integration tests fail with BRANCH_PHYSIO_DISABLED in the dev DB
---

The physio feature guard's branch gate (`resolvePhysioGate`) treats an **empty**
`org_settings.physio_enabled_branches` as "all branches enabled", but a **non-empty**
list as an allow-list. The physio integration test setup only upserts the org-level
`physio_module_enabled` / `physioIpdIntegration` flags — it does NOT touch
`physio_enabled_branches`.

**Why:** Some dev DBs carry stale `physio_enabled_branches = [1..10]` on org 1, which
does not include the high-range test branch (e.g. `1_076_991`). Every physio IPD-orders
integration test then 403s with `BRANCH_PHYSIO_DISABLED` — including tests you did not
touch — masking your actual result. CI starts from a fresh/empty list so it passes there.

**How to apply:** When physio integration tests all 403 with `BRANCH_PHYSIO_DISABLED`,
it's dev-DB drift, not your code. Temporarily clear the allow-list to verify, then restore:
`UPDATE org_settings SET physio_enabled_branches = '[]'::jsonb WHERE org_id = 1;`
(restore the original array afterward). Empty = all branches pass.
