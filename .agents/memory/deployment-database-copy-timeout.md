---
name: Publish database and build failures
description: Replit publish failures may occur during database provisioning or from unsafe deploy-time database commands.
---

When a publish build log ends after “Copying development database to production database” and never reaches an artifact build or startup probe, treat it as a publishing database-provisioning timeout rather than an application compilation failure. Repeated attempts may later append “Successfully copied development database to production database” while the build remains failed; that still indicates the platform copy/promotion pipeline failed, not the app build. A build can also complete the app image successfully and still fail afterward if Publish must apply a very large schema diff (for example, an empty production schema versus a large development schema). If the build reaches a custom migration command and reports `DATABASE_URL is required`, remove the deploy-time migration instead of trying to inject a production URL; Replit's Publish flow owns production schema changes.

**Why:** Repeated failed builds may expose only a few platform log lines and can spend about 20 minutes in the database-copy phase, while a later failure may reveal an unsafe artifact command that assumes `PROD_DATABASE_URL` exists. The app image can be valid even when schema provisioning or promotion fails. Production database schema must not be mutated by every application build.

**How to apply:** Inspect `listDeploymentBuilds`/`getDeploymentBuild` first, then `checkDatabase`. Validate artifact builds and health locally. Keep production build commands build-only, and let Publish apply the development-to-production schema diff; retry publishing or contact Replit support only when the platform copy step itself times out.