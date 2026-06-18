---
name: Payments integration-test scope FKs
description: Pitfalls writing supertest integration tests against authed /api/payments/* routes
---

When writing supertest integration tests against authed `/api/payments/gateways/*`
routes (and likely other org/branch-scoped routes that call `assertBranchInOrg`):

- The route's `assertBranchInOrg(orgId, branchId)` selects `auth_branches`
  WHERE `id = branchId AND org_id = orgId`. If your seed `INSERT INTO auth_branches`
  omits `org_id`, the lookup returns empty and the route responds **404** (not 401/403).
  Always insert the branch with `org_id` matching the token's `orgId` (default org is 1).
  **Why:** the symptom is an opaque 404 on every request, easy to misread as a routing bug.

- `logAuditTrail` writes rows into `audit_trail_tpa` that FK-reference `branch_id`,
  and an immutability trigger (`prevent_audit_trail_mutation`) forbids deleting them.
  So `afterAll` cannot delete the branch (or the admin user the audit row references).
  **How to apply:** make branch/user teardown best-effort (try/catch) or just leave the
  residue; use a per-pid unique TAG so leftover rows stay unique and harmless.
