---
name: api-server typecheck baseline
description: How to interpret a failing `tsc` on artifacts/api-server when verifying a change.
---

Running `pnpm --filter @workspace/api-server exec tsc -p tsconfig.json --noEmit`
reports a large number of errors (hundreds) that are PRE-EXISTING and
unrelated to most changes — e.g. missing `bwip-js` types, `apiKey` not on
Express `Request`, duplicate payment-adapter identifiers, physio/vc
`org_settings` column mismatches, `tpa-integration.ts` casts.

**Why:** This is a big legacy codebase that runs via a bundler (`build.mjs`
→ esbuild) at runtime, not via a clean `tsc` gate, so the strict full-project
typecheck was never driven to zero.

**How to apply:** A green full api-server typecheck is not achievable. To
verify your own change: (1) run `pnpm run typecheck:libs` FIRST — without it,
`tsc -p` on the artifact emits spurious `org_settings`/physio/vc errors
because the composite lib `.d.ts` are stale; (2) then confirm your touched
files and line ranges do NOT appear in the error log (grep the log for your
filename and line numbers). The hims artifact, by contrast, DOES typecheck
clean (exit 0).
