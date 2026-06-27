---
name: WebhookSubscriptions.test.tsx runtime + reporter quirks
description: Why this hims vitest file is hard to run to a clean summary locally, and how to verify it anyway
---

`artifacts/hims/src/pages/admin/__tests__/WebhookSubscriptions.test.tsx` (~157 tests, heavy keyboard-drag/timer tests in the first `retention staleness` describe) routinely runs **longer than the 120s bash-tool budget**, so foreground runs hit `timeout` exit 124 before the summary line.

Reporter pitfalls observed:
- Default reporter **block-buffers** stdout to a non-tty file; if the run is killed/reaped before clean exit, the buffer is lost and the log shows only the `RUN` banner.
- `--reporter=junit --outputFile` **only writes on clean process exit**. This suite keeps a worker/handle alive (open timers/SSE-style handles), so the process lingers and the junit file stays 0 bytes — it never flushes.

What works for verification:
- **stderr flushes live** — `grep -c "No queryFn was passed"` (and `F` failure markers via `--reporter=dot`) are reliable even on a partial/timed-out run.
- `--reporter=dot` prints a `·` per pass / `F` per fail incrementally; count those.

**Why:** repeatedly chasing a clean summary line here wastes turns. **How to apply:** for warning/console-noise tasks, assert on the live stderr count + dot failure markers across a long-but-partial run rather than waiting for a full green summary in one bash call.
