---
name: DrizzleQueryError wraps pg error code on .cause
description: Why route handlers matching `e.code === "23505"` silently miss unique-violation errors and fall through to 500
---

# DrizzleQueryError hides the pg error code on `.cause`

A failed Drizzle query (insert/update/etc.) throws a `DrizzleQueryError`, NOT the
raw node-postgres error. The original pg `DatabaseError` (with `.code` like
`"23505"`) is on `err.cause`, so a top-level check `String(e?.code) === "23505"`
is `undefined !== "23505"` and never matches.

**Symptom:** a route that intends to convert a duplicate-key violation into a
friendly 409 instead falls through to its generic 500 branch. Seen in
`artifacts/api-server/src/routes/physio/discharge.ts` (duplicate discharge →
500 `PHYSIO_DISCHARGE_CREATE_FAILED` instead of 409 `DISCHARGE_EXISTS`).

**How to apply:** when matching pg SQLSTATE codes around any Drizzle query, walk
the cause chain — e.g. check `e?.code` AND `e?.cause?.code` (or unwrap until you
find a `code`). The transactional rollback itself still works correctly; only
the error-classification (status code) is affected.
