---
name: HIMS e2e — live SSE delivery to a parked (non-reloaded) page
description: Two traps when asserting a cross-session SSE push lands in a second browser context that is NOT reloaded — request-body matching and connection-pool starvation.
---

When an HIMS webhook/audit e2e asserts that session B reacts to session A's change over the *live* SSE channel (no reload of B), two independent traps stack up:

1. **`request.postData()` returns empty in this local Playwright env.** The established specs in `webhook-subs-shared-view-history-filter-sync.spec.ts` pin a "settled PUT" by matching the JSON body (`body.includes('"viewName":"…"')` etc.). That works in CI but **returns `""` locally**, so the `waitForResponse` predicate never matches and times out at 20s — even the existing test #1 fails this way locally. Do NOT key a wait on PUT body content if you want to verify locally. Match method+url only (DELETE has no body anyway), or — stronger for a cross-session test — key off the **observable outcome on B** (e.g. B's Clear-filters button surfacing + B's input mirroring A's value). That proves the round-trip end-to-end without trusting the writer's wire shape.

2. **The WebhookSubscriptions page opens 3 long-lived SSE EventSources** (`/webhooks/subscriptions/stream`, `/saved-views/events/stream`, `/webhooks/audit-history/filters/stream`). On HTTP/1.1 the per-host connection pool (~6) gets contended during page load and the *filters* stream B depends on can stall in "connecting" and never see A's push — B times out waiting. The other specs dodge this because they **reload B and re-read over a fresh GET**; a test that needs *live* delivery into a parked B must free pool slots. Fix: `page.route("**/webhooks/subscriptions/stream*", r => r.abort())` and the same for `**/saved-views/events/stream*` on BOTH pages before navigation. The page's SSE error/backoff path treats the abort as a transient blip.

**Cost note:** with the two streams aborted, the abort/reconnect churn (every ~5s) plus two full set→clear SSE round trips across two contexts pushes the test to ~110-150s. Bump the per-test budget: `test.setTimeout(180_000)` (precedent: `webhook-subs-realtime-opportunistic-reconnect.spec.ts` uses `test.setTimeout(120_000)`). The suite default is 90s (`playwright.config.ts`).

**Why:** chasing a non-matching PUT-body wait and an SSE starvation timeout cost several 45-150s runs.
**How to apply:** any new e2e in this suite that asserts a peer SSE push lands in a second, non-reloaded browser context.
