---
name: HIMS runtime-DDL ratchet
description: How schema changes must be made in the HIMS api-server, and why boot bootstraps became no-ops.
---

# HIMS schema changes go in migrations, not at runtime

Schema DDL for the HIMS api-server must live in versioned Drizzle migrations
under `lib/db/drizzle/` (paired with a `meta/_journal.json` entry). Do NOT add
new `db.execute(sql`CREATE ...`)` / `pool.query(`ALTER TABLE ...`)` runtime DDL.

**Enforcement:** a ratcheting guard (`scripts/src/check-runtime-ddl.ts`, npm
`@workspace/scripts run check-runtime-ddl`, registered as the `ddl-guard`
validation) scans `artifacts/api-server/src` (excluding tests), strips comments,
and fails if a non-allowlisted file contains CREATE/ALTER DDL. The embedded
ALLOWLIST is the set of *pre-existing* offenders pending migration — it is a
ratchet: only remove entries, never add. New runtime DDL anywhere fails CI.

**Why:** boot-time bootstraps made startup schema non-deterministic and the logs
noisy ("Tables bootstrapped"/"ensured"/"Branch Bootstrap"). Migrations make the
schema authoritative and reviewable.

## Boot bootstrap conversion pattern (faithful-migrate + no-op)
When migrating a boot `bootstrap*`/`backfill*`/`ensure*` function:
1. Write the DDL + backfill faithfully as a migration; replicate any JS-derived
   values (e.g. `categoriseCancellationReason`) as SQL CASE.
2. Convert the function to a no-op (`return Promise.resolve();`) — keep it
   exported so `index.ts` boot orchestration stays stable — and strip its logs.
3. **Preserve non-DDL runtime logic in-place.** E.g. `ot-branch-bootstrap.ts`
   keeps publishing the unassigned-rooms admin alert + its recheck scheduler;
   `ai-bootstrap.ts bootstrapVendorPortalTables` keeps the bcrypt demo-vendor +
   QR-template seed (needs a runtime hash) and only drops the CREATE/ALTER.

## Still runtime (allowlisted, follow-up batches)
Remaining "Tables bootstrapped"/"table ready" startup lines come from the
allowlisted batches NOT yet migrated: route-level lazy bootstraps
(`routes/*.ts`), public-api lazy index/table helpers
(`services/public-api/*.ts`), `rbac/seed-runner.ts`, seeds (`seed/*.ts`), and
data-only backfills (`order-bill-backfill`, `webhook-signed-at-backfill`,
`rbac/branch-backfill`). These are tracked as follow-ups; migrate then drop from
the allowlist.

**How to apply:** before adding any schema change, write a migration + journal
entry; run `ddl-guard` validation; never grow the allowlist.
