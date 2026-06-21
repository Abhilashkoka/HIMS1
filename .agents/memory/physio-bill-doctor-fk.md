---
name: physio billing test doctor_id FK
description: why physio per-session billing integration tests must seed a real doctor and pass it as physioId
---

# Physio per-session bill needs a valid doctor_id

The dev DB has `patient_bills.doctor_id → doctors(id)` FK (CI's bootstrap DDL omits it — classic migration journal drift). The physio sign-off bill sets `doctor_id = session.physio_id`, and `physio_id` defaults to the JWT `userId` when the session was created without an explicit `physioId`. The JWT user is an `auth_users` row, NOT a `doctors` row.

**Why:** so a per-session physio bill INSERT 500s on FK violation in the dev DB whenever the test creates sessions without `physioId` (the existing Task #1012 billing test hits this too — it only "passes" in CI where the FK is absent).

**How to apply:** in physio billing integration tests, create sessions with `physioId: <seeded DOCTOR_ID>` (a real `doctors` row), not the JWT user. Package-bill paths are unaffected (the package purchase bill is created separately).
