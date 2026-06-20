---
name: Validation run summary under-reports failures
description: Why you must grep the raw validation log instead of trusting the run/agent summary.
---
The `startValidationRun` runSummary and human-readable run summaries can list FEWER failing tests than actually failed. A run that "reported 3 failures in files A/B/C" had additional consistent failures in another large file (WebhookSubscriptions.test.tsx) that the summary silently omitted.

**Why:** the summary layer truncates/samples; large slow suites (~270s, 185 tests) get under-counted.

**How to apply:** after any validation run, read `.local/state/workflow-logs/<runId>/validation.shell.exec.0`, strip ANSI (`sed 's/\x1b\[[0-9;]*m//g'`), and grep for `^ FAIL ` lines plus the final `Test Files`/`Tests  N passed|failed` tallies. Treat those as ground truth, not the summary. Stderr warnings (DOM nesting `<a> in <a>`, chart width 0, aria-describedby) are NOT failures.
