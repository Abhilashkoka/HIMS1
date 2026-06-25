---
name: Physio e2e RBAC user_roles seeding
description: How to make a non-admin user load real physio (requireRbac) endpoint data in a Playwright e2e spec.
---

# Physio e2e specs that hit real `requireRbac` endpoints as a non-admin must seed `user_roles`

`requireRbac` (artifacts/api-server middleware) only bypasses `super_admin`/`org_admin`. Every other role goes through `hasPermission`, which reads the `user_roles` table (Drizzle `rbacUserRolesTable`, SQL table name is `user_roles`; roles live in `roles`). A freshly INSERTed `auth_users` row has NO `user_roles` row, so it gets "No roles assigned" → 403 on every gated endpoint. The login JWT's legacy `role` string drives ONLY frontend gating (e.g. the dashboard caseload picker visibility), NOT API permissions.

**Why:** existing physio e2e specs sidestepped this — they either stub the endpoints with `page.route`, use `org_admin` (which bypasses RBAC entirely), or only hit endpoints gated on a screen the legacy role already covers. The first spec to assert a non-admin loads real overdue data hit the 403 wall.

**How to apply:**
- `requireRbac` hardcodes `ORG_ID_DEFAULT = 1`, so permission + branch-scope lookups ALWAYS use org 1, regardless of the JWT org. Seed `user_roles` with `org_id = 1` and a role id from `roles WHERE org_id = 1`. (System roles are seeded for org 1 only.)
- Set `branch_ids = [yourTestBranchId]` (integer[]) so `getUserBranchScope` returns it and `resolveRequestBranchScope` pins the scope; the data query still filters `org_id` by the JWT org via `getOrgId(req)` (= `req.user.orgId`), so seed your data rows under the test org.
- `branch_admin` is in the frontend manager set (picker shows) BUT its default `grant_screens.physio` OMITS `physio_assessments` — and the overdue endpoint requires `physio_assessments` view. Map the branch_admin user's `user_roles` to the `hospital_admin` role (grant_all_except → includes it). This mirrors the codebase's own convention in `services/rbac/demo-user-roles.ts` (demo `branch.admin` → `hospital_admin`). Keep the JWT `role` = `branch_admin` so the picker still renders.
- `user_roles` has no ON DELETE CASCADE on `user_id` — delete `user_roles` rows explicitly in `afterAll` before deleting `auth_users`.

**Latent product gap noticed:** a real (non-test) `branch_admin` sees the team caseload picker but its default role can't load team overdue data (missing `physio_assessments` view) — picker visibility set and endpoint RBAC requirement are out of sync.
