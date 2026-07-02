---
name: Audit-panel date-preset persistence
description: Where the shared-view audit panel's quick-pick date preset is stored and why it's re-anchored on every mount.
---

# Shared-view audit panel: remembered date preset

The "Recent shared-view changes" audit panel (WebhookSubscriptions.tsx)
persists which quick-pick preset (Last 7 days / Last 30 days / This quarter /
Year to date) the admin last picked, as `datePresetId` on the `HistoryFilters`
bundle.

**Key split:** `datePresetId` lives ONLY in the per-user localStorage bundle.
The server filter row (`webhook_audit_history_filters`) stores just the resolved
`from_date`/`to_date` — it deliberately does NOT carry the preset id, and
`normalizeAuditHistoryFilters` strips any extra field from the PUT body.

**Why:** the resolved dates a preset produces are frozen at click time. To keep
"last 7 days" relative, the panel re-computes the range against *today* on mount
(`reapplyActivePreset`) instead of restoring the stored literal dates. Since the
server can't carry the id, the hydration path re-attaches it from LS (or
`derivePresetId`s it from the dates), and the realtime/SSE path re-derives it
from the incoming dates.

**How to apply:** a manual From/To edit must set `datePresetId: null` so the
literal range sticks. The quick-pick "active" highlight keys off
`datePresetId === preset.id`, not date equality. Pure helpers
(`recomputePresetRange`, `derivePresetId`, `normalizeHistoryDatePresetId`) live
in `webhook-subscriptions/auditHistoryDates.ts` and are unit-tested. If you ever
need the preset to survive cross-device, you'd have to add a server column +
migration + runtime ensure (see `hims-runtime-ddl-ratchet.md`).
