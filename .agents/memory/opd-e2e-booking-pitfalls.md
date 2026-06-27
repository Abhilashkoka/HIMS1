---
name: OPD e2e real-booking pitfalls
description: Two non-obvious failures when an e2e books an OPD appointment through the real /opd/appointments/book endpoint.
---

When an e2e test books an OPD appointment end-to-end through the real
`POST /api/opd/appointments/book` route (not seeding rows directly), two
non-obvious things bite:

1. **appointment_number length budget.** The server generates
   `APT/<year>/<branch_code>/<7-digit-seq>` into a `varchar(30)` column.
   Fixed chars = 17, so `branch_code` must be ≤ 13 or the INSERT 500s with
   `value too long for type character varying(30)`. Test branch codes are
   often `${TAG}-br`, so keep TAG short (≤ 9 chars).
   **How to apply:** budget branch_code length whenever a test books through
   the real endpoint; seeding rows directly bypasses this.

2. **Confirm/booked buttons match by aria-label, not visible text.** The
   OPD confirm-step buttons set `aria-label="Appointment booked"` /
   `"Appointment already booked"` (lowercase), while the visible text is
   Title-Cased ("✓ Appointment Booked" / "Appointment Already Booked").
   Playwright's accessible name = the aria-label, so
   `getByRole("button", { name: /^Appointment Booked$/ })` (no `i`) never
   matches. Use the case-insensitive flag: `/^Appointment Booked$/i`.
   **Why:** accessible name precedence (aria-label wins over text content).

Also: `/opd/*` routes are gated by `requireRbac("opd", …, "view")`, which
fail-closes on a user with no `user_roles` row → 403 "No roles assigned"
on the first doctors/list call. See `physio-e2e-rbac-user-roles-seeding.md`
for the seed shape (org-1 hospital_admin role, branch_ids pinned).
