---
name: WebhookSubscriptions.test.tsx catch-all render crashes
description: Org-admin/deliveries-tab cards in WebhookSubscriptions crash under the test's catch-all {} mock unless explicitly mocked.
---

The shared `WebhookSubscriptions.test.tsx` authFetch mock ends in a catch-all
`return json({})`. Several cards on the deliveries tab read nested fields off
their query `data` with NO field guard, so a `{}` payload makes them throw
during render (TypeError on `.toLocaleString()` / `.join()`), which Vitest
reports as an uncaught exception and fails whichever test was rendering.

**Why:** these crashes only surface when a *new* query/card starts rendering in
a test path that didn't before (e.g. flipping `mockedRoles` to `org_admin`, or
adding a sibling card on the same tab). They are pre-existing gaps, not caused
by your feature — but they will block your tests until mocked.

**How to apply:** when adding anything to the deliveries tab or running its
tests, add a dedicated mock branch BEFORE the catch-all for each unmocked
endpoint the render touches. Known offenders that need well-typed zero payloads:
- `/public-api/webhooks/admin/signed-at-backfill-status` → `{lastRunAt:null,lastRunRows:0,...}`
- `/admin/webhook-redaction-keys` (org-admin only) → `{keys:[],defaults:[],maxKeys,maxKeyLength}`
Also: a generic `/retention-stats` catch-all returns the *deliveries* stats
shape; a new per-feature retention-stats endpoint must be matched BEFORE it or
it inherits the wrong shape (missing totalRows/cumulativeCleared).
