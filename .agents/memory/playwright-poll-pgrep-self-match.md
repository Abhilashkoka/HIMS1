---
name: Playwright e2e local run — polling + buffering pitfalls
description: Why a passing Playwright spec looked like it "hung for minutes" when run from the bash tool, and the reliable way to run/observe it locally.
---

Running an HIMS Playwright spec from the bash tool repeatedly *appeared* to hang for many minutes with an empty log, even though the tests actually passed in ~13s each. Two independent traps stacked up:

1. **`pgrep -f "playwright test"` self-matches the polling shell.** The bash tool runs the command via `bash -c "... pgrep -f 'playwright test' ..."`, so the polling shell's own argv contains the literal `playwright test` and pgrep reports a false "STILL RUNNING" forever. Never poll for a pattern that appears in the polling command itself — match the node/cli path, check `ps -eo pid,etimes,args`, or grep a pattern the poller doesn't contain.

2. **`list` reporter block-buffers to a pipe.** When stdout is a redirect/pipe (`> /tmp/x.log`), Playwright's output only flushes at process exit, so a mid-run `cat` shows nothing. `stdbuf -oL` on the `pnpm` wrapper does NOT fix it (the buffering is in the node child).

**Reliable recipe:** pre-start `vite preview` on the built port yourself (setsid) and confirm 200, so Playwright's `webServer` (reuseExistingServer:true) reuses it instantly; then run the spec **in the foreground** with an internal `timeout NN` and `> file 2>&1`, and read the file after it returns. Foreground + bounded `timeout` lets the bash tool capture the real pass/fail summary without guessing when it finished.

**Why:** wasted ~6 runs/several minutes chasing a non-existent hang. The spec was fine the whole time.
**How to apply:** any time you run/observe a Playwright (or similarly long node) spec from the bash tool in this repo.
