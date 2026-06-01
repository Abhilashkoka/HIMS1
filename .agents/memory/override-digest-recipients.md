---
name: Override digest recipient lists
description: How admin-managed weekly override-email recipients resolve and which opt-out/exclusion rules apply on each send path.
---

# Override digest recipient lists

Admins manage two recipient lists for the weekly finance override digest: a
global "always include" list and per-branch lists, stored in
`finance_override_digest_recipients` (global rows use `branch_id IS NULL`).

**Resolution:** a branch's configured recipients = global ∪ that-branch list,
deduped. These are unioned with the role-derived finance leads at send time.

**Opt-out / exclusion asymmetry (important):**
- Admin-managed addresses behave like operator-configured shared mailboxes:
  they are NOT tied to an `auth_users` row, so they bypass per-user opt-out.
- The **immediate** high-value override email path applies the cross-digest
  excluded list; the **weekly** `runForBranch` path does NOT apply the excluded
  list. This asymmetry is pre-existing — don't "fix" one path to match the
  other without checking intent.

**Why:** keeps a single consistent notion of "valid recipient" by reusing
`validateRecipients` from `admin-alert-digest.ts` (lowercase, dedupe, cap at
MAX_EXTRA_RECIPIENTS=50), while letting finance teams add/remove notification
targets without a redeploy.

**How to apply:** any new override-digest send path must call
`getConfiguredOverrideRecipientsForBranch(branchId)` and union it in; validate
new recipient input through `validateRecipients` so the dropped-entry report
stays consistent with the UI labels.
