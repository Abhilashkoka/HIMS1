---
name: Webhook replay must re-verify, fail closed
description: Replaying a stored payment webhook must re-run the same HMAC verification over persisted raw bytes/headers, never trust the stored parsed payload.
---

# Webhook replay re-verifies (fail closed)

Any "replay this webhook" admin action for payment webhooks MUST re-run the
exact same signature verification the live receiver does, over the persisted
raw request bytes + signature headers — not the stored parsed JSON.

**Why:** the parsed payload is attacker-influenced once trusted; a replay that
skips HMAC verification lets a tampered/forged stored row mutate payment state.
A code review rejected a first version for exactly this.

**How to apply:**
- Persist raw body + signature headers at receipt (nullable columns) so replay
  has something to verify against.
- Share ONE verifier between the live receiver and replay so they can't drift.
- Fail closed: if a row predates raw capture (legacy, null inputs) or the
  signature no longer matches any configured secret (rotated), refuse and
  mutate nothing (distinct error → HTTP 422). Legacy rows are intentionally
  unreplayable.
