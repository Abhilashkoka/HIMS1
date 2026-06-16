---
name: Emit helper eventId override drift
description: domain-events.ts emit helpers can silently drop an eventId override inside an inner async closure.
---

Most `emit*` helpers in `artifacts/api-server/src/services/public-api/domain-events.ts`
call `fire({... eventId ...})` directly, but `emitBillingCancelled` wraps the
`fire()` call in a `void (async () => { ... })()` closure (it awaits
`resolveCancellationCategory`). When adding an `opts.eventId` override, the
**inner** `fire()` call must use `opts.eventId ?? \`billing.cancelled:${b.id}\``.

**Why:** A task once added the `eventId` param + JSDoc to `emitBillingCancelled`
but left the inner closure hardcoding `billing.cancelled:${b.id}`. The override was
silently ignored, so namespaced OT-cancel events were emitted under the wrong id
and a namespaced-id lookup found zero deliveries — even though the sibling
`emitBillingRefunded` (no closure) honored the override correctly.

**How to apply:** When wiring a new override/param into any emit helper, grep for
the actual `fire(`/`emitEvent(` call site (not the param list) and confirm the new
value is threaded through. Watch for emitters whose payload-building is deferred
into an async IIFE.
