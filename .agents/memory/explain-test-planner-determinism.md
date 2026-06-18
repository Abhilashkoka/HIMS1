---
name: Deterministic index pick in EXPLAIN e2e tests
description: How to make Postgres reliably choose a date-range index in an EXPLAIN-based test
---

To assert "this query uses index X" against a real `EXPLAIN ANALYZE`, you must
make the planner *choose* the index deterministically — a tiny table is seq-scanned
no matter what.

**Recipe (used by the bills-explain admin-page e2e):** for a throwaway org, seed a
lopsided dataset — many rows *outside* the query window (e.g. ~2000 bills dated
2020) plus a handful *inside* it (e.g. 8 bills in the target month) — then run
`ANALYZE <table>` so the planner has fresh stats. With a selective date-range
predicate the planner then picks the index scan over a seq scan.

**Why:** without enough out-of-window rows the table is too small / unselective and
the planner prefers a seq scan; without `ANALYZE` it lacks the row-count stats to
estimate selectivity. Both pieces are required.

**How to apply:** verify the chosen plan empirically first (executeSql against the
dev DB on a throwaway org, then clean up the probe rows) before baking the seed
counts into the spec. Respect NOT-NULL/FK columns when seeding (e.g. patient_bills
needs bill_number, patient_id→patients(id), bill_type, items jsonb).
