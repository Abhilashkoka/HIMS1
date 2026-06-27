---
name: physio reports org_id JOIN ambiguity
description: Why unqualified org_id in physio_appointments↔auth_users JOIN queries throws 42702
---
Both `physio_appointments` and `auth_users` carry an `org_id` column. Any
late-checkins / reports query that `LEFT JOIN auth_users` (to resolve
`physio_name`) and then filters `WHERE org_id = ...` is ambiguous and throws
Postgres 42702 ("column reference org_id is ambiguous"), which the route turns
into a 500 (PHYSIO_REPORT_FAILED).

**Rule:** Always qualify the column as `physio_appointments.org_id` in these
JOIN queries (single-table queries are fine unqualified).

**Why:** The bug was masked on dev DBs by an earlier org_settings column-drift
503 in the physio feature guard; once the guard passed, the ambiguous JOIN
surfaced. It breaks anywhere auth_users has org_id (i.e. real schema).

**How to apply:** When adding/editing any physio report aggregate that joins
auth_users for therapist names, qualify org_id (and any other shared column)
with the source table.
