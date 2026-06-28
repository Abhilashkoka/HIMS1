---
name: api-server typecheck baseline
description: How to interpret a failing `tsc` on artifacts/api-server when verifying a change.
---

Running `pnpm --filter @workspace/api-server exec tsc -p tsconfig.json --noEmit`
on a checkout where the workspace libs are NOT built reports a huge number of
errors (~900). These are almost ENTIRELY phantom/cascade errors from
unresolved `@workspace/db` / `@workspace/api-zod` declarations — including
TS7030 "not all code paths return", `org_settings` column mismatches,
`apiKey`-not-on-Request, physio/vc errors, etc. When a route handler's imports
from a workspace lib fail to resolve, TS can't infer types and emits cascading
errors that LOOK like real code defects but are not.

**Why:** api-server typechecks with `tsc -p ... --noEmit` (non-build mode) but
references composite libs; references resolve to each lib's `dist/*.d.ts`. If
those are missing/stale, every symbol imported from the lib breaks, cascading
across the whole artifact.

**How to apply:** A green full api-server typecheck IS achievable and is the
expected state. ALWAYS run `pnpm run typecheck:libs` FIRST to build the lib
`.d.ts`; then `pnpm --filter @workspace/api-server run typecheck` exits 0. CI
(`.github/workflows/api-server-typecheck.yml`) already does build-libs → typecheck
in that order. If you see hundreds of errors, build libs before concluding
anything is wrong — do not try to "fix" the cascade errors in route code.
