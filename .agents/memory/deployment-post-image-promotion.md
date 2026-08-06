---
name: Publish post-image promotion gap
description: How to interpret publish builds that finish image creation but fail before runtime logs appear.
---

When a publish build completes dependency installation, artifact builds, security scanning, image creation, and image-manifest push, but is still marked failed with no subsequent startup, health-check, or runtime logs, treat it as a post-build promotion/provisioning failure. Build warnings such as Expo package compatibility, ignored optional build scripts, and sourcemap-location messages are not proof of the cause when the bundles complete.

**Why:** The build record can contain no explicit final error even though the deployment service fails after the image is accepted; adding application logging cannot help if the new container never starts.

**How to apply:** Verify the artifact production run and startup path locally, check deployment metadata for the prior successful version, retry once, and provide the build/deployment IDs plus the last image-push log to Replit Support if the same pattern repeats.