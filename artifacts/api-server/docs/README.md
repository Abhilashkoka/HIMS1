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
- [Bills `category=` filter](#bills-category-filter) — cancellation
  category filter on `/v1/bills` and the companion
  `/v1/bills/cancellation-categories` discovery endpoint.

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
| `GET  /api/v1/bills/cancellation-categories` | API key | List the valid `category=` values for `/v1/bills` |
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
| `GET /api/v1/patients`| Patient registration date (`patients.registered_at`).                          |
| `GET /api/v1/visits`  | Visit date (`opd_visits.visit_date`).                                          |
| `GET /api/v1/bills`   | Bill effective date — `COALESCE(cancelled_at, bill_date)` — so cancellations bucket by when the cancellation happened, not when the original bill was raised. |

All three endpoints accept **`dateField=`** to switch the bucketing
column. The vocabulary is per-endpoint — each surface ships its own
allow-list — but the shape is identical: a semantic default that
preserves prior behaviour, plus `created_at` for the row's system
landed-on time. Reconciliation jobs ("which rows landed in our
system in this window") should use `created_at` on whichever
endpoint they're paginating.

| Endpoint              | `dateField=` (default first)         | Bucketed by                                        |
| --------------------- | ------------------------------------ | -------------------------------------------------- |
| `GET /api/v1/patients`| `registered_at`, `created_at`        | `patients.registered_at` (default — the patient's registration moment, which can be earlier than the row's system insert time for patients backfilled from a legacy EMR) or `patients.created_at` (system landed-on time). Existing rows are backfilled so `registered_at` defaults to `created_at` until your hospital starts setting it explicitly, so integrations that don't opt in see no behaviour change. |
| `GET /api/v1/visits`  | `visit_date`, `created_at`           | `opd_visits.visit_date` (default — when the visit happened) or `opd_visits.created_at` (when the row landed in HIMS). |
| `GET /api/v1/bills`   | `effective`, `created_at`            | `COALESCE(cancelled_at, bill_date)` (default — cancellations bucket by when the cancellation happened) or `patient_bills.created_at` (system landed-on time). |

Any other value returns **HTTP 400** with the allowed vocabulary in
the response `allowed` array, e.g.:

```json
{ "error": "invalid 'dateField'; expected one of: visit_date, created_at", "allowed": ["visit_date", "created_at"] }
```

Matching is case-insensitive (the value is lower-cased before lookup).

The admin-facing webhook delivery log
(`GET /api/public-api/webhooks/:id/deliveries` and the matching
`.csv` export) accepts the same `dateField=` toggle alongside its
existing `since=` / `until=` ISO bounds:

- `dateField=created_at` *(default)* — the delivery row's own
  `created_at`, i.e. when the event was queued. Existing behaviour,
  preserved for callers that don't pass this.
- `dateField=effective` — `COALESCE(delivered_at, created_at)`, so a
  delivery queued long ago but actually sent in this window is
  bucketed against the send time. Mirrors the bills endpoint's
  effective-date semantics so a partner reconciling "every bill
  whose webhook landed this week" can use the same toggle word on
  both surfaces.

Unknown `dateField` values 400 with `allowed: ["created_at", "effective"]`.

## Bills `category=` filter

`GET /api/v1/bills` accepts an optional **`category=`** query param that
narrows the result set to a single cancellation category — useful for
partner reports like "all `duplicate` cancellations last month" in a
single call. Supplying `category` implicitly restricts the query to
cancelled rows (non-cancelled bills have a `NULL`
`cancellation_category`), so you don't also need `cancelled=true`.

### Allowed values

The accepted vocabulary is the union of:

- The four **built-in** categories emitted by the
  [`billing.cancelled` webhook](./webhook-events.md):
  `duplicate`, `appointment_cancelled`, `patient_request`, `other`.
- Any **per-org custom** categories an admin has defined via the
  *Webhooks → Cancellation phrase mappings* admin UI (e.g. `re_billed`,
  `wrong_dept`, `walked_out`).

Matching is case-insensitive (the value is lower-cased before lookup).
An unknown value returns **HTTP 400** with the full `allowed` array in
the response body so you can see what the org currently accepts:

```json
{ "error": "invalid category", "allowed": ["duplicate", "appointment_cancelled", "patient_request", "other", "re_billed"] }
```

The recommended way to discover the allowed values up-front (so you
can populate a dropdown or validate input before issuing the request)
is the companion endpoint described next, rather than deliberately
failing a request just to read the `allowed` array.

### `GET /api/v1/bills/cancellation-categories`

Returns the full vocabulary of cancellation categories the caller's
org accepts on the `category=` filter of `GET /api/v1/bills` — i.e.
the built-in categories plus any per-org custom categories the org's
admins have defined. This is the same list the `/v1/bills` route
surfaces in its 400 `allowed` array, but exposed as a first-class read
so partner integrations can render dropdowns and validate input
upfront instead of having to deliberately fail a request.

**Auth & scope.** API-key auth (`X-Api-Key: <key>`). Requires the
`bills:read` scope. The response is tenant-scoped to the caller's
org, so each org sees its own custom categories merged on top of the
shared built-ins. Branch-pinned keys see the same vocabulary —
categories are an org-level concept and are not branched.

**Request.**

```http
GET /api/v1/bills/cancellation-categories HTTP/1.1
Host: <your-hims-host>
X-Api-Key: <key with bills:read>
```

No query params, no body.

**Response — 200.**

```json
{
  "categories": [
    "duplicate",
    "appointment_cancelled",
    "patient_request",
    "other",
    "re_billed",
    "walked_out",
    "wrong_dept"
  ],
  "builtin": [
    "duplicate",
    "appointment_cancelled",
    "patient_request",
    "other"
  ],
  "custom": [
    "re_billed",
    "walked_out",
    "wrong_dept"
  ],
  "version": "v1-3f2a1b9c-1718700000000-3"
}
```

- `builtin` — the four built-in categories, in their canonical order.
  Stable: existing values will not be renamed or removed.
- `custom` — the org's admin-defined categories, alphabetically
  sorted. Empty array when the org hasn't defined any.
- `categories` — the merged vocabulary you can pass to `category=` on
  `/v1/bills`: built-ins first (in canonical order), then custom
  categories (alphabetically). Duplicates are removed in case an
  admin happened to re-define a built-in name.
- `version` — an opaque freshness token for the org's vocabulary. It
  changes whenever an admin adds, edits, or deletes a custom category
  (or a future release changes the built-in set). The same value is
  returned in the `ETag` response header. Treat it as opaque — do not
  parse it; just compare for equality.

Pass any value from `categories` straight back as `category=` on
`/v1/bills`. The list is forward-compatible — new built-in categories
may be added in future releases, and admins can add or remove custom
categories at any time. **A partner who caches this list in a
long-lived UI should not re-pull the full payload on every page load.**

#### Cache-then-revalidate (cheap freshness checks)

The endpoint advertises a freshness signal so you can keep a cached copy
and cheaply confirm it is still current:

- Every `200` response carries a strong **`ETag`** header (and the
  identical `version` field in the body), plus `Cache-Control:
  no-cache` to tell intermediary caches to always revalidate.
- On later requests, send the stored value back in an
  **`If-None-Match`** header. If nothing changed, the server replies
  **`304 Not Modified`** with **no body** — a cheap "your cache is
  still good" answer. If the vocabulary changed, you get a fresh `200`
  with the new list and a new `ETag`.

Recommended pattern:

1. First fetch: store both the `categories` list and the `ETag` (or
   `version`).
2. Revalidate (e.g. when opening the dropdown, or on a low-frequency
   timer): re-request with `If-None-Match: <stored ETag>`.
   - `304` → keep using the cached list.
   - `200` → replace the cached list and stored `ETag`.

```http
GET /api/v1/bills/cancellation-categories HTTP/1.1
Host: <your-hims-host>
X-Api-Key: <key with bills:read>
If-None-Match: "v1-3f2a1b9c-1718700000000-3"
```

```http
HTTP/1.1 304 Not Modified
ETag: "v1-3f2a1b9c-1718700000000-3"
Cache-Control: no-cache
```

This lets you avoid drifting out of date (and sending `category=`
values the org will reject with `400`) without paying for the full
payload on every check.

**Errors.**

- `401` — missing or invalid `X-Api-Key`.
- `403` — the key is missing the `bills:read` scope.
