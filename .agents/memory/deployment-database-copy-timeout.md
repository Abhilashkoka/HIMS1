---
name: Publish database-copy timeout
description: Repeated publish failures can stop during Replit's development-to-production database copy before artifact builds run.
---

When a publish build log ends after “Copying development database to production database” and never reaches an artifact build or startup probe, treat it as a publishing database-provisioning timeout rather than an application compilation failure. Confirm the development database is reachable and validate production build commands locally before escalating.

**Why:** Repeated failed builds may expose only a few platform log lines and can spend about 20 minutes in the database-copy phase, while local app builds remain successful.

**How to apply:** Inspect `listDeploymentBuilds`/`getDeploymentBuild` first, then `checkDatabase`. Do not add application migrations or deployment workarounds until the copy step completes; retry publishing or contact Replit support with the build IDs and timestamps.