---
name: Webhook delivery-body retention purger only NULLs bodies
description: The webhook_deliveries retention purger keeps rows; child cleanup must be explicit.
---

The retention purger for `webhook_deliveries` (`purgeOldDeliveryBodies` in
`artifacts/api-server/src/services/public-api/webhooks.ts`) only **NULLs** the
heavy `response_body` / `response_headers` columns on rows past the retention
window. It never deletes the parent delivery row.

**Why:** the parent row is kept for audit/metadata; only the large payload
columns are reclaimed. Consequence: the `ON DELETE CASCADE` FK from
`webhook_delivery_attempts(delivery_id)` never fires, so per-attempt audit rows
(one per delivery try) accumulate forever unless pruned explicitly.

Do NOT confuse this with `pruneOldWebhookDeliveries` in
`webhook-purger-alert.ts` — that operates on a *different* table
(`webhook_purger_alert_delivery`, the per-URL alert log), not `webhook_deliveries`.

**How to apply:** any cleanup of `webhook_deliveries` children must scope on the
parent delivery's `created_at` (not rely on cascade) and run batched. The
`webhook_delivery_attempts` cleanup lives inside the same `db.transaction` as the
body-NULL UPDATE, scoped by parent `created_at < cutoff`, and must stay
independent of the body-NULL predicate — otherwise it would skip attempts for
deliveries whose bodies were already purged on a prior tick.
