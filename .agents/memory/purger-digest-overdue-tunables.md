---
name: Purger digest overdue tunables location
description: Where the editable Purger Digest settings live and how overdue grace/repeat resolve.
---

# Purger digest settings UI lives in Administration.tsx, not WebhookSubscriptions.tsx

The editable Purger Digest settings form (enable, hour/minute/timezone,
recipients, and now overdue grace + reminder cadence) is the `PurgerDigestTab`
component in `artifacts/hims/src/pages/Administration.tsx` (tab value
`purger-digest`). `WebhookSubscriptions.tsx` only has a *read-only* schedule
query + the overdue chip — it does NOT edit settings. Task briefs sometimes
point at WebhookSubscriptions.tsx for "the settings dialog"; the real editor is
in Administration.tsx.

# Overdue grace / reminder cadence resolution

`webhook_purger_digest_settings.overdue_grace_hours` / `overdue_repeat_hours`
are nullable. `getPurgerDigestSettings()` resolves the effective value as
**persisted setting → env override → hardcoded default** (2h grace, 24h repeat)
and always returns a concrete number on `overdueGraceHours`/`overdueRepeatHours`.
`tickDigestOverdueAlert` reads those off the settings object (it already calls
getPurgerDigestSettings), so it no longer reads the env vars directly.

**How to apply:** new digest-settings columns go in BOTH a migration AND the
runtime ensure ALTER in `webhook-purger-digest.ts` (allowlisted in
check-runtime-ddl, dev DB migrate pipeline is blocked so only the runtime
ensure runs there). Bounds: grace 0–168h, repeat 1–168h.
