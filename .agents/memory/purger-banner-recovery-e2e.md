---
name: Purger failure-banner recovery e2e
description: How to e2e-assert the webhook purger red banner/alert/red-bars CLEAR after a successful tick.
---

# Asserting the purger failure surface clears after recovery

Both the delivery-body and shared-view-events retention cards derive
`lastTickStatus` from the **newest per-tick history row** (`webhook_purge_runs`
/ `webhook_shared_view_events_purge_history`, `ORDER BY id DESC`), and the
failed-tick count alert + red chart bars read the rolling window
`purge-history?limit=60` (sparkline reads newest 50). A single recovery row is
NOT enough to clear the red surface — the previously-failed row (and any
unrelated dev-DB failures) still sit inside the limit-60 window, so
`purgeErrorCount > 0` keeps the alert + red bars up.

**Rule:** to assert the failure surface fully clears, flood a *full* rolling
window of success rows (≥60), not just one. BIGSERIAL gives the inserts the
highest ids so they occupy the head of the `ORDER BY id DESC` window and push
the failed row(s) past the horizon. Then `lastTickStatus` flips to "ok",
`purgeErrorCount` → 0, and every red bar disappears.

**Why:** history tables are append-only and global (not org-scoped); you can't
delete real rows, and the window is the only thing that gates the UI. Flooding
is the only env-robust way to guarantee a clean window regardless of dev-DB
pollution.

**How to apply:**
- Insert success rows with `generate_series(N, 1, -1)` so the last-inserted
  (g=1) row is the newest tick.
- Success rows have a null `error`; to keep them cleanable, stamp a marker into
  `error` anyway — a row with `success=true` still renders blue/"ok"
  regardless of `error` (status = `success===false ? error : ok`).
- Assert cleared with `toHaveCount(0)` (auto-retry) on
  `[data-testid="<stale-warning>"][data-severity="error"]` (the amber
  `severity="warning"` variant is allowed to remain), the error-alert testid,
  and `[data-testid^="<bar-prefix>"][data-status="error"]`.
- Keep recovery specs in the SAME file as the failure-banner spec under serial
  mode — a parallel recovery spec flooding the global tables would flip the
  failure spec's newest row to "ok" and break it.

Spec: `artifacts/hims/e2e/webhook-admin-purger-failure-banner.spec.ts`.
