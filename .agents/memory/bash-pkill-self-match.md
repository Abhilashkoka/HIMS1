---
name: bash tool pkill -f self-match
description: Why pkill -f / broad process kills in the bash tool silently kill the running shell and lose all output.
---

# Broad `pkill -f` kills the bash tool's own shell

When running `pkill -f "<pattern>"` (or `pkill -9 -f`) inside a bash tool
command, the pattern is matched against EVERY process's full command line —
including the very shell executing your script. If your command text contains
the pattern string (e.g. you `pkill -f "vite"` from a script that also launches
vite at `node_modules/.bin/vite`), pkill kills its own shell. The tool then
returns exit 143/137 with **no output** (buffered stdout is discarded on
SIGTERM).

**Why:** the bash tool only returns captured stdout when the command exits
cleanly; a self-inflicted SIGTERM/SIGKILL discards everything, so the failure
looks like a mysterious "no output" timeout rather than a kill.

**How to apply:** to manage background servers from the bash tool:
- Free ports with `fuser -k 8080/tcp 21597/tcp` (port-based, never matches the
  shell command string).
- Kill your own launched servers by recorded PID (`kill $API_PID $VITE_PID`),
  not by `pkill -f`.
- Never leave background processes running when the command returns — a lingering
  child keeps the stdout pipe open, so the tool waits until its own timeout,
  SIGTERMs, and you lose all output. Do the full start→test→kill lifecycle in
  ONE bash call that terminates everything before returning.
