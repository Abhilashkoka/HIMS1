---
name: Per-org override email threshold
description: Why the high-value finance override email threshold is per-org and how it resolves.
---

# Per-org high-value override email threshold

The immediate high-value finance-override email threshold is **per-org**, not a
single global value, even though the rest of the alert-digest settings
(cadence, recipients, opt-out) live on the singleton `admin_alert_digest_settings`
row.

**Decision:** keep the singleton for genuinely global fields; store the threshold
in a parallel table `admin_alert_digest_org_thresholds` (org_id PK). A per-org row
overrides; when absent, resolution falls back to the singleton's
`immediate_email_threshold` as the global default. Org 1 is seeded from the
singleton value.

**Why:** a 1-lakh override is routine for a tertiary hospital but exceptional for
a small clinic, so each tenant must set its own bar. A parallel table avoided a
destructive migration of the singleton and preserves a sane global default.

**How to apply:** `getDigestSettings`, `getImmediateOverrideEmailThreshold`, and
`updateDigestSettings` all take an `orgId`. `sendImmediateOverrideEmail` must use
the invoice's org (`ctx.orgId`). Admin routes scope to the caller's org via
`adminOrgId(req)`. If you add more per-org digest fields, extend the parallel
table — do not move global fields off the singleton.
