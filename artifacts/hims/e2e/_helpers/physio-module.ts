import { pool } from "@workspace/db";

/**
 * Ensure physiotherapy is enabled for the given org.
 *
 * Physio is a strict-toggle paid addon (`defaultEnabled: false` in
 * MODULE_REGISTRY). The frontend `ModuleGate` short-circuits any
 * `/physio` route to a "Module unavailable" screen whenever
 * `/api/auth/permissions` reports physio as disabled, so episode
 * detail / discharge pages never render and there'd be nothing for
 * Playwright to assert against.
 *
 * Historical context: before Task #1178, `routes/rbac.ts` hardcoded
 * `ORG_ID = 1` when resolving `disabledModulesForCaller`, so every
 * physio Playwright spec had to bootstrap the org-1 toggle row. That
 * bug is fixed — the resolver now reads the caller's actual org from
 * the JWT — so each spec should enable physio under its seeded
 * throwaway org instead of polluting org 1. Pass `fixtures.orgId`
 * here and clean the row up in `afterAll`.
 *
 * This is the single source of truth for that bootstrap. Every physio
 * Playwright spec must call it from `beforeAll` instead of inlining
 * its own copy.
 */
export async function ensurePhysioEnabledForOrg(orgId: number): Promise<void> {
  await pool.query(
    `CREATE TABLE IF NOT EXISTS module_toggles (
       id          SERIAL PRIMARY KEY,
       org_id      INTEGER NOT NULL,
       branch_id   INTEGER,
       module_key  VARCHAR(50) NOT NULL,
       is_enabled  BOOLEAN NOT NULL DEFAULT TRUE,
       updated_by  INTEGER,
       created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
       updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
     )`,
  );
  await pool.query(
    `CREATE UNIQUE INDEX IF NOT EXISTS module_toggles_org_uq
       ON module_toggles(org_id, module_key) WHERE branch_id IS NULL`,
  );
  await pool.query(
    `INSERT INTO module_toggles (org_id, branch_id, module_key, is_enabled)
     VALUES ($1, NULL, 'physio', TRUE)
     ON CONFLICT (org_id, module_key) WHERE branch_id IS NULL
     DO UPDATE SET is_enabled = TRUE`,
    [orgId],
  );
}
