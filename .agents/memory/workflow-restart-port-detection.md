---
name: Workflow restart port-detection failure (uvicorn/python)
description: When restart_workflow reports DIDNT_OPEN_A_PORT but the service actually binds and serves — how to tell it's a platform issue, not your code.
---

# Symptom
`restart_workflow` (and the `restartWorkflow` code callback) repeatedly fail a Python/uvicorn
service with `code: DIDNT_OPEN_A_PORT` ("didn't open port N"), even though the captured workflow
output shows `Application startup complete` and `Uvicorn running on http://0.0.0.0:N`.
`getWorkflowStatus` returns `openPorts: null` despite the process binding and answering curl 200.

# How to confirm it's the platform, not your code
1. Run the exact workflow command manually in bash (`cd artifacts/<svc> && python main.py`) and
   curl the health endpoint — if it returns 200, the code is fine.
2. **Control test:** call `restart_workflow` on a *different, untouched, known-working* uvicorn
   service. If that ALSO fails with DIDNT_OPEN_A_PORT while its log shows startup complete, the
   restart-detection path is broken for the whole session — it is not your service.
3. Check `free -m` / `uptime` — if RAM is plentiful and load avg is ~0, it is NOT resource pressure.

# Important gotchas observed
- The boot path (services started at environment boot) detects ports fine; only the *restart* path
  is broken. A full environment restart/reload recovers all services via the working boot path.
- The supervisor **reaps** any process that binds a managed port (e.g. 8000/8099) but isn't the
  workflow's own tracked process. So starting the service manually/detached (setsid) does NOT
  persist — it serves a request or two, then is killed with no traceback. Don't rely on manual
  starts to keep a managed service up.
- `python -c "import main"` then curl-from-bash is the reliable way to verify the code itself.
- Heavy lifespan startup work delays the bind: uvicorn runs the lifespan `startup` event BEFORE it
  binds the listening socket, so slow DB work (e.g. `init_db()` doing CREATE EXTENSION +
  metadata.create_all) pushes the port open later. Move non-essential startup work to a background
  thread so the socket binds immediately. (Good hygiene regardless, but did NOT fix the detection
  bug here — the bug persisted even with instant bind.)

**Why:** spent a long debugging loop assuming the service code/startup was at fault; the decisive
signal was the untouched control service failing identically + `openPorts: null` while serving 200.

**How to apply:** if you see DIDNT_OPEN_A_PORT but manual run serves 200 and a control service also
fails, stop editing the service — surface it as a platform blocker and recommend a full environment
restart. Don't burn turns retrying restart_workflow.
