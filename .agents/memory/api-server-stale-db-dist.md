---
name: api-server typecheck phantom missing @workspace/db export
description: A real, present @workspace/db export shows as "has no exported member" in api-server typecheck — caused by stale lib/db declaration output, not bad code.
---

# Phantom "@workspace/db has no exported member X" in api-server typecheck

`pnpm --filter @workspace/api-server typecheck` runs `tsc -p tsconfig.json --noEmit`.
api-server lists `@workspace/db` in tsconfig `references`, so TS resolves the package
to lib/db's **declaration output** (`lib/db/dist/**/*.d.ts`), NOT to `src/` — even
though `package.json` `exports` point at `./src/index.ts`. `tsc -p` (not `--build`)
does NOT rebuild referenced projects; it only reads their `.d.ts` from disk.

**Symptom:** a symbol that genuinely exists in `lib/db/src/schema/*.ts` and is
re-exported through the barrels reports `TS2724 '"@workspace/db"' has no exported
member named 'X'`. The error file is usually NOT in your diff. An incremental
workflow run can PASS (cached `.tsbuildinfo`) while a fresh validation run FAILS —
because the committed/built `dist/*.d.ts` is stale and missing the symbol.

**Why:** lib/db is `composite` + `emitDeclarationOnly` to `dist/`. Incremental
state (`.tsbuildinfo`) can believe the build is current while `dist` lacks a
recently-added export, so consumers typecheck against stale declarations.

**How to apply:** Don't treat it as a code bug or skip validation. Rebuild the lib
declarations: `pnpm exec tsc --build lib/db/tsconfig.json --force` (full
`tsc --build --force` may get killed on time/resources — target the one lib).
Verify with `rg X lib/db/dist/schema/<file>.d.ts`, then re-run the api-server
typecheck. `pnpm run typecheck:libs` before leaf typechecks avoids this in general.
