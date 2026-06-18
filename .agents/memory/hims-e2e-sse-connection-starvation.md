---
name: HIMS e2e SSE connection starvation
description: Why a post-load fetch hangs forever in HIMS admin e2e tests on HTTP/1.1, and how to fix it
---

The Webhook Subscriptions admin page (and the global NotificationBell in the
admin shell) open several long-lived EventSource/SSE streams at once
(subscriptions/stream, saved-views/events/stream, audit-history/filters/stream,
notifications/admin-alerts/stream).

**Symptom:** In a Playwright e2e against the dev/preview server (HTTP/1.1), an
ordinary fetch issued *after* the page loads (e.g. the per-subscription audit
GET behind the History dialog) hangs forever — the React Query stays in its
loading branch and never resolves/errors. A plain node `fetch` to the *same*
URL returns in ~13ms, which makes it look like a backend bug. It is not: the
server + vite proxy are fine.

**Also manifests as broken navigation into lazy routes.** Clicking a header
link (or `page.goto`) into a `React.lazy` admin route reached *from* an
SSE-heavy page (e.g. /admin/webhooks → /admin/webhooks/bills-explain) stalls
the dynamic chunk import: the request can't get a socket, so the Suspense
fallback ("Loading…") is stuck, the app goes blank, or `page.goto` times out
at `domcontentloaded` (30s). The console shows a misleading "script has an
unsupported MIME type ('text/html')" — it's the starved import, not a real
MIME/optimizer problem (curl of the same module returns 200 text/javascript
instantly). Don't chase it as vite on-demand dep optimization.

**Root cause:** The browser caps concurrent connections per origin at ~6 over
HTTP/1.1. The persistent SSE sockets consume the pool, so the new fetch can't
get a socket. Confirmed via in-page diag: `navigator.serviceWorker.controller`
is null (rules out the PWA service worker), yet an in-page `fetch(...audit)`
times out while node fetch is instant.

**Why:** Production serves these over multiplexed HTTP/2 so there's no
starvation; the bug only manifests in the HTTP/1.1 dev/test stack.

**How to apply:** In the spec, `page.route(...).abort()` the SSE streams the
test does NOT need, keeping only the one under test (e.g. subscriptions/stream
for realtime-invalidation assertions). Do this before `page.goto`. This frees
the connection pool for the post-load fetch. Don't chase it as a server bug and
don't rely on waitForResponse(status===200) on the audit endpoint — prefer
UI-state assertions (loading→empty/list) which also read cleaner.

**One-shot WRITES hang the same way, not just reads.** A post-load DELETE/PUT
(e.g. peer admin deleting a shared chip via the X→confirm flow) also can't get a
socket once the ~6 streams are established, so `waitForResponse(DELETE)` times
out even though the request was *sent* (visible via `page.on("request")`) — it
just never gets a connection to receive a response on. When a spec needs zero
realtime push (drives everything off explicit reloads/fetches), abort ALL
streams with one route, not just the surplus ones:
`page.route((u) => u.pathname.endsWith("/stream"), (r) => r.abort())` on every
page/context before its `goto`. Install per-page (peer + author contexts each
need it).
