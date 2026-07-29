---
name: CRM two renewal notifications are intentional
description: Why two distinct renewal notifications exist in the CRM and must not be merged/deduped
---
The CRM emits two separate renewal-related in-app notifications with different
targets and deep-links. They are intentionally distinct — do not "fix" one to
match the other or collapse them.

- `renewal_due` (older, in `runChurnScan`): targets the **contract creator**,
  deep-links to `/crm/contracts/:id`. Left as-is.
- `renewal_slipping` (Task: warn CSMs on slip): targets the **account owner**
  (`crm_accounts.assignedTo`), deep-links to `/crm/accounts/:id/health`, and is
  owner-mutable per account.

**Why:** different audiences (deal author vs. account owner) and different
landing surfaces (contract record vs. Account 360 health card). A CSM owning an
account is not necessarily the person who authored the contract.

**How to apply:** when touching renewal notifications, scope the change to the
correct type. The renewal-slip scan lives in `renewalAlertService.ts` (daily
scheduler tick); its stage rule mirrors the health snapshot's "most relevant
active contract" = earliest endDate, tie → highest contractValue.
