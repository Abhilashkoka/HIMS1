# HIMS Public API — Partner Docs

This directory is the partner-facing reference for integrating with
HIMS. Everything here is part of the public contract.

## Index

- [Webhook event catalogue](./webhook-events.md) — every event we
  emit, when it fires, the payload shape, and branch semantics.
- [Response headers HIMS persists](./webhook-events.md#response-headers)
  — the allow-list of response headers we store on each delivery
  (everything else is dropped before persistence).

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
