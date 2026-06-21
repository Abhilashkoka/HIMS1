---
name: Physio routes are behind a strict addon feature guard
description: Why physio integration tests 403 unless org/branch enablement is seeded
---

Every `/api/physio/*` route (including `POST /physio/hep/:id/send`) sits behind a
strict addon gate that 403s `PHYSIO_MODULE_DISABLED` when the caller's org has the
physio addon off, and `BRANCH_PHYSIO_DISABLED` when the org is on but the caller's
branch isn't in the org's enabled-branches allow-list.

**Why:** Physio is an opt-in addon (default OFF), so an org with no settings row is
treated as disabled — admins are NOT exempt. Integration tests that only seed domain
fixtures (patients, episodes) but skip org enablement will 403 on *every* test in the
file, including ones unrelated to the change, masking the real result.

**How to apply:** physio integration tests must seed an org-settings row enabling the
module (module-enabled = true) with an empty enabled-branches list. A null branchId in
the JWT passes the branch sub-check when the list is empty. Two distinct symptoms:
`PHYSIO_MODULE_DISABLED` = org not enabled; `BRANCH_PHYSIO_DISABLED` = branch not in the
allow-list (dev DB org 1 carries a stale non-empty allow-list that excludes high-range
test branches — clear to empty to verify, then restore).
