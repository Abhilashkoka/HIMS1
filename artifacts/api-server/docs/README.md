# HIMS Public API — Partner Docs

This directory is the partner-facing reference for integrating with
HIMS. Everything here is part of the public contract.

## Index

- [Webhook event catalogue](./webhook-events.md) — every event we
  emit, when it fires, the payload shape, and branch semantics.
- [Response headers HIMS persists](./webhook-events.md#response-headers)
  — the allow-list of response headers we store on each delivery
  (everything else is dropped before persistence).
- [Date-range filters](#date-range-filters) — the shared `from=` / `to=`
  rules for `/v1/patients`, `/v1/visits`, and `/v1/bills`.

## Authentication

- **Partner API (`/api/v1/*`)** — pass `X-Api-Key: <key>` on every
  request. Keys are scoped (e.g. `patients:read`, `visits:read`)
  and may be branch-pinned.
- **Webhook deliveries** — verify the `x-hims-signature` header
  using your subscription's HMAC secret. The signing scheme and
  retry policy are described in the webhook catalogue.

## Surfaces

| Surface                          | Auth          | Purpose                              |
| -------------------------------- | ------------- | ------------------------------------ |
| `GET  /api/v1/me`                | API key       | Introspect the calling key           |
| `GET  /api/v1/patients`          | API key       | List patients (cursor + `from`/`to` by registration date) |
| `GET  /api/v1/patients/:id`      | API key       | Read a single patient                |
| `GET  /api/v1/visits`            | API key       | List visits by patient or doctor (cursor + `from`/`to` by visit date) |
| `GET  /api/v1/bills`             | API key       | List bills (cursor + `from`/`to` by effective date) |
| `POST /api/public-api/webhooks`  | Staff JWT     | Create a subscription                |
| `GET  /api/public-api/webhooks`  | Staff JWT     | List subscriptions                   |
| `POST /api/public-api/webhooks/test` | Staff JWT | Emit a `ping.test` event             |

The partner v1 surface is intentionally read-only. Mutations stay on
the staff surface where workflow + audit trail are richer.

## Date-range filters

`GET /api/v1/patients`, `GET /api/v1/visits`, and `GET /api/v1/bills`
all accept the same optional `from=` / `to=` query params for bounding
the result set to a window. The rules are identical across the three
endpoints — they share a single parser
([`src/lib/iso-date-range.ts`](../src/lib/iso-date-range.ts)) — so
once you've integrated one, the other two behave the same way.

### Accepted formats

Both `from` and `to` accept either:

- **Date-only** — `YYYY-MM-DD` (e.g. `2026-04-01`)
- **Full ISO 8601 datetime** — e.g. `2026-04-01T00:00:00Z` or
  `2026-04-01T12:30:00+05:30`

Anything else (`garbage`, `1`, `2026-13-99`, `2026-02-31`, etc.) is
rejected. The calendar check is strict: invalid dates do not silently
roll over.

### Inclusivity

- Both bounds are **inclusive**.
- A **date-only `to`** is automatically extended to end-of-day
  (`23:59:59.999` UTC), so `to=2026-04-30` includes everything that
  happened on April 30. Pass a full ISO datetime if you need a
  tighter cut-off.
- A **date-only `from`** is treated as start-of-day (`00:00:00` UTC).

### Errors

All three endpoints return **HTTP 400** with `{ "error": "..." }` for:

| Condition                              | Error message                                                                     |
| -------------------------------------- | --------------------------------------------------------------------------------- |
| `from` is not ISO-shaped / invalid     | `invalid 'from' date; expected ISO 8601 (e.g. 2026-04-01 or 2026-04-01T00:00:00Z)` |
| `to` is not ISO-shaped / invalid       | `invalid 'to' date; expected ISO 8601 (e.g. 2026-04-30 or 2026-04-30T23:59:59Z)`   |
| `from > to`                            | `'from' must be on or before 'to'`                                                |

Either bound may be omitted; supply only `from=` for "since X" or only
`to=` for "up to Y".

### Which timestamp each endpoint buckets by

The shared parser only validates the dates — the column the bounds
apply to is endpoint-specific:

| Endpoint              | Bucketed by                                                                    |
| --------------------- | ------------------------------------------------------------------------------ |
| `GET /api/v1/patients`| Patient registration date (`patients.created_at`).                             |
| `GET /api/v1/visits`  | Visit date (`opd_visits.visit_date`).                                          |
| `GET /api/v1/bills`   | Bill effective date — `COALESCE(cancelled_at, bill_date)` — so cancellations bucket by when the cancellation happened, not when the original bill was raised. |

`GET /api/v1/bills` additionally accepts **`dateField=`** to switch
the bucketing column:

- `dateField=effective` *(default)* — `COALESCE(cancelled_at, bill_date)` as above.
- `dateField=created_at` — the row's system `created_at`, useful for
  "which bills landed in our system in this window" reports that don't
  care about the business date.

Any other value returns 400 with the allowed vocabulary. The other
two endpoints do not currently expose `dateField`.
