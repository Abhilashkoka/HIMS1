---
name: Immediate override-email per-invoice log
description: How high-value override-email outcomes are persisted and surfaced per AP invoice.
---

The immediate (high-value) override-email outcome is persisted per AP invoice in
`finance_override_immediate_email_log` (PK `invoice_id`, latest-wins upsert via
`recordImmediateOverrideEmailLog` in `finance-override-digest.ts`).
`sendImmediateOverrideEmail` records its outcome through a local `done()` wrapper
on every return path.

**Why:** finance leads need an in-app confirmation that a high-value alert email
actually went out (and to whom / when), and a visible flag when a send failed, so
they can chase it manually.

**How to apply:**
- The two global "feature unusable" states (`skipped_threshold_disabled`,
  `skipped_email_disabled`) are deliberately NOT persisted — only per-invoice
  decisions get a row, so the audit view shows a muted dash otherwise.
- Read paths must call exported `ensureImmediateOverrideEmailLogTable()` before
  LEFT JOINing, because the table is created lazily on first send and may not
  exist yet (the override-history report at `GET /finance/reports/override-history`
  does this).
- Re-approving an invoice overwrites the row (we only keep the most recent send).
