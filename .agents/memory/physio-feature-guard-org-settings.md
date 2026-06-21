---
name: Physio API gate reads org_settings, not module_toggles
description: Why physio e2e/real-endpoint specs need an org_settings row, and which dev-DB columns drift locally
---

# Physio addon enablement has TWO independent gates

A physio spec (or any real `/api/physio/*` caller) is gated twice, by **different sources of truth**:

1. **Frontend `ModuleGate`** → `/api/auth/permissions` → `module_toggles` table.
   Enabled in e2e via `ensurePhysioEnabledForOrg(orgId)` (`artifacts/hims/e2e/_helpers/physio-module.ts`).
2. **API edge `physioFeatureGuard`** (`middleware/physio-feature-guard.ts`) → `resolvePhysioGate` → `getPhysioSettings` → **`org_settings.physio_module_enabled`** (+ `physio_enabled_branches`).

**Rule:** `ensurePhysioEnabledForOrg` alone is NOT enough for a spec that hits a real physio endpoint and asserts the page renders. With no `org_settings` row, `getPhysioSettings` returns DEFAULTS (`physioModuleEnabled=false`) → guard 403 `PHYSIO_MODULE_DISABLED` → React page shows "module unavailable"/"Episode not found", so `page-physio-episode-detail` never appears.

**Fix in beforeAll (after the helper):**
```sql
INSERT INTO org_settings (org_id, physio_module_enabled, physio_enabled_at)
VALUES ($1, TRUE, NOW())
ON CONFLICT (org_id) DO UPDATE SET physio_module_enabled = TRUE;
```
`physio_enabled_branches` defaults to `[]` → every branch counts as enabled, so the caller's branch passes. Clean up the `org_settings` row in afterAll. (Specs that only STUB the episode endpoint — e.g. the deep-link spec — never hit the guard and don't need this.)

**Why:** the guard fail-closes. If `getPhysioSettings` THROWS (not "disabled"), you get 503 `PHYSIO_GATE_UNAVAILABLE`, not 403 — that signals a thrown query, usually local dev-DB column drift (see below), not a disabled toggle.

# Local dev-DB drift on physio columns (CI uses drizzle-push, dev DB lags)

`getPhysioSettings` does a wide typed SELECT of ~35 `physio_*` columns on `org_settings`; the episode GET selects all `physio_care_episodes` columns. If ANY selected column is missing in the dev DB, the whole query throws → 503 / 500. Seen missing locally (added via `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`):
- `org_settings.physio_review_timezone` — `varchar(64) NOT NULL DEFAULT 'UTC'`
- `physio_care_episodes.specialty` — `varchar(60)`

**How to apply:** when a physio route 500/503s locally with `column "X" does not exist`, it's drift — `ALTER` the dev DB to match `lib/db/src/schema/*.ts`; do NOT change app code. CI (drizzle-kit push) already has these.
