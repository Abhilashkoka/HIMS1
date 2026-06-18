---
name: WebhookSubscriptions test unmocked-card aborts
description: Why adding a feature to WebhookSubscriptions can "newly reveal" unrelated failing tests, and how to mock new admin cards correctly.
---
Several admin cards in `artifacts/hims/src/pages/admin/WebhookSubscriptions.tsx` read server fields without optional chaining (e.g. `data.keys.join(...)`, `data.lastRunAt.toLocaleString()`). The test file's `authFetch` mock has a catch-all that returns a truthy `{}` for unmatched URLs, so an unmocked card gets `data = {}`, then crashes on `data.X.method()`. That throw is an uncaught async error (resolves after the query settles) which aborts the WHOLE test file partway through.

**Why this matters:** when the file aborts at test ~68/185, every later test (including any you add) silently never runs and is reported as failing-by-abort. Adding the missing mock branch lets the file run to completion — which then REVEALS genuine pre-existing assertion failures in later describe blocks (e.g. "retention staleness": filterShape gained a `dropped` field, diff-line format drift, in-flight badge timing, tombstone counts). Those are not caused by your change; they were masked by the abort.

**How to apply:** when you add or touch a card here, add a matching branch in the test's `authFetch` mock returning a *well-typed* payload (match the real response interface exactly), handling GET vs PATCH/PUT/POST as needed. Don't rely on the catch-all `{}`. Verify via the full `test-hims` workflow, not isolated `-t` runs — the abort/bleed only reproduces when the whole file runs. Running the single file via bash times out (>120s); use the workflow.
