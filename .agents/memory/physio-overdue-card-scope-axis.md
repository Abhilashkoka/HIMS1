---
name: Physio overdue dashboard card scope axis
description: Which column the "Reviews due" overdue card filters on, vs the upcoming/digest cards — matters for seeding e2e/integration data.
---

The PhysioDashboard "Reviews due" (overdue) card calls `listOverdueReviews("me")`,
which hits `selectOverdueReviewsForOrg(orgId, {physioId})`. That selector scopes by
**`physio_care_episodes.primary_physio_id = physioId`** — the EPISODE's primary
physio — NOT `physio_progress_reviews.physio_id`.

**Why:** the upcoming-reviews and review-digest paths deliberately scope on a
DIFFERENT axis (`physio_progress_reviews.physio_id = <clinician>`). The two cards
answer different questions, so the same review can appear under different physios.

**How to apply:** when seeding an overdue review for a given logged-in user
(`physioId="me"` resolves to the JWT userId), set the parent episode's
`primary_physio_id = <that user id>`. Setting only the review's `physio_id` will NOT
make the row appear in the overdue card. The physio_* columns carry no FK, so the
id can be an `auth_users.id` (need not be a `doctors.id`).
