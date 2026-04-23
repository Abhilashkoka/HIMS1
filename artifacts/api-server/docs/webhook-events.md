# HIMS Webhooks — Event Catalogue

This is the authoritative list of webhook event types HIMS emits to
registered partner endpoints. If an event is not on this page, it is
not part of the public contract and may change or disappear without
notice.

For setup (creating a subscription, signature verification, retry
behaviour) see [README.md](./README.md).

## Envelope

Every delivery POSTs the same envelope. The per-event `data` shape is
documented below.

```json
{
  "id":      "evt_<24-char-base64url>",
  "type":    "patient.created",
  "created": "2026-04-23T10:15:30.000Z",
  "data":    { /* event-specific payload, see below */ }
}
```

Headers on every delivery:

| Header                     | Notes                                            |
| -------------------------- | ------------------------------------------------ |
| `x-hims-signature`         | `t=<unix>,v1=<hex>` — HMAC-SHA256 of `t.body`    |
| `x-hims-event-type`        | Same as `type` in the body                       |
| `x-hims-event-id`          | Same as `id` in the body — use for idempotency   |
| `x-hims-checksum-sha256`   | Hex SHA-256 of the raw request body              |
| `user-agent`               | `HIMS-Webhooks/1.0`                              |

Respond `2xx` within 10 s to acknowledge. Any other status (or
timeout) is retried with exponential backoff. The schedule is up to
**8 attempts** total (1 initial + 7 retries) with delays of 30 s,
1 m, 2 m, 5 m, 15 m, 1 h, 4 h between attempts — about 5 h 24 m of
wall-clock time before the delivery is marked `failed`. Endpoints
that may be down longer than that should be paired with a
reconciliation poll against the v1 read endpoints.

## Branch semantics

Subscriptions can be **branch-pinned** (only events from that branch)
or **org-wide** (`branch_id = NULL`, receives every event in the org).
Each event below is tagged:

- **branch** — fan-out goes to subscribers pinned to the originating
  branch *and* org-wide subscribers. Most clinical/transactional
  events are branch-scoped.
- **org** — only org-wide subscribers receive it. Used for genuinely
  cross-branch reports.

The originating branch is decided by the emitter and is not part of
the JSON payload — instead it's encoded in *which* subscribers get
the delivery. If you need branch context inside your handler,
subscribe with a branch-pinned subscription.

## Event types

### `patient.created`  *(branch)*

Fires once when a new patient record is registered. Does **not**
fire on subsequent edits.

```json
{
  "id": 4821,
  "mrn": "MRN-0004821",
  "first_name": "Asha",
  "last_name": "Rao",
  "date_of_birth": "1992-07-14",
  "gender": "F",
  "phone": "+91XXXXXXXXXX",
  "registration_branch_id": 3,
  "created_at": "2026-04-23T10:15:30.000Z"
}
```

Aadhaar is never included. ABHA ID is included only if linked.

### `patient.updated`  *(branch)*

Fires on demographic edits (name, contact, address, allergies,
medical history). Does not fire for status-only flips. Payload
shape matches `patient.created` plus `updated_at`.

### `visit.created`  *(branch)*

Fires when an OPD visit row is created (typically at appointment
check-in or walk-in registration).

```json
{
  "id": 99012,
  "patient_id": 4821,
  "doctor_id": 17,
  "case_id": 5520,
  "visit_date": "2026-04-23",
  "chief_complaint": "Fever, 3 days",
  "status": "open",
  "branch_id": 3,
  "created_at": "2026-04-23T10:20:00.000Z"
}
```

### `visit.updated`  *(branch)*

Fires when a visit's diagnosis, status, or vitals change. Same
payload shape as `visit.created` plus `updated_at`.

### `bill.created`  *(branch)*

Fires when a bill is generated (OPD, IPD, pharmacy, lab — all
billing flows route through the same emitter).

```json
{
  "id": 73210,
  "bill_number": "INV-2026-0073210",
  "patient_id": 4821,
  "visit_id": 99012,
  "bill_type": "OPD",
  "gross_amount": 1850.00,
  "discount_amount": 0.00,
  "tax_amount": 92.50,
  "net_amount": 1942.50,
  "status": "unpaid",
  "branch_id": 3,
  "created_at": "2026-04-23T10:42:11.000Z"
}
```

Currency is INR. Amounts are decimal numbers, never strings.

### `bill.updated`  *(branch)*

Fires on amendments (item added/removed, discount applied,
re-pricing). Payload mirrors `bill.created` plus `updated_at`.
Status-only transitions to `paid` are emitted as `bill.paid`
instead.

### `bill.paid`  *(branch)*

Fires when a bill transitions to fully paid (across cash, card,
UPI, cashless, mixed tender). Partial payments do **not** fire this
event — wait for the final settlement.

```json
{
  "id": 73210,
  "bill_number": "INV-2026-0073210",
  "patient_id": 4821,
  "net_amount": 1942.50,
  "amount_paid": 1942.50,
  "payment_mode": "upi",
  "paid_at": "2026-04-23T11:05:42.000Z",
  "branch_id": 3
}
```

### `billing.paid`  *(branch)*

Fires when a bill transitions to fully paid via the billing engine
payment flow (across cash, card, UPI, cashless, mixed tender).
Partial payments do **not** fire this event — wait for the final
settlement that drops `balance_due` to `0`.

```json
{
  "id": 73210,
  "billNumber": "INV-2026-0073210",
  "patientId": 4821,
  "billType": "OPD_consultation",
  "branchId": 3,
  "netAmount": "1942.50",
  "amountPaid": "1942.50",
  "balanceDue": "0",
  "paymentStatus": "paid",
  "paymentMode": "upi",
  "paidAt": "2026-04-23T11:05:42.000Z"
}
```

`paymentMode` is the single tender used (e.g. `cash`, `card`, `upi`,
`cashless`) or `mixed` when the settlement combined multiple tenders.

### `visit.cancelled`  *(branch)*

Fires when an OPD visit transitions to status `cancelled`. Same
payload shape as `visit.created` plus `cancelledAt` and an optional
`reason` (currently always `null`; reserved for future cancellation
notes).

### `lab.result.finalised`  *(branch)*

Fires when a lab report is marked `completed` (results entered and
locked). Does **not** fire on intermediate status changes such as
`sample_collected` or `in_progress`. Result values are not included
in the payload — fetch them via the v1 read endpoints.

```json
{
  "id": 8821,
  "patientId": 4821,
  "doctorId": 17,
  "testName": "CBC",
  "testCategory": "haematology",
  "branchId": 3,
  "finalisedAt": "2026-04-23T12:40:00.000Z"
}
```

### `radiology.result.finalised`  *(branch)*

Fires when a radiology report transitions from `draft` to `final`
(after the radiologist signs off). Amendments are not (yet) emitted
as separate events.

```json
{
  "id": 442,
  "orderId": 9001,
  "patientId": 4821,
  "modality": "CT",
  "branchId": 3,
  "isCritical": false,
  "finalisedAt": "2026-04-23T13:15:00.000Z"
}
```

`isCritical` flags reports that triggered the critical-finding
workflow before sign-off.

### `admission.created`  *(branch)*

Fires when a new IPD admission row is created. Bed-less admissions
created by org/super admins fire with `branchId: null` and only
reach org-wide subscribers.

```json
{
  "id": 312,
  "patientId": 4821,
  "doctorId": 17,
  "caseId": 7720,
  "bedId": 88,
  "branchId": 3,
  "admittedAt": "2026-04-23T09:00:00.000Z"
}
```

### `admission.discharged`  *(branch)*

Fires when an admission transitions to status `discharged`. Only
fires after TPA and billing clearance gates have passed — failed
discharge attempts (e.g. blocked by unpaid balance) do not emit.

```json
{
  "id": 312,
  "patientId": 4821,
  "doctorId": 17,
  "caseId": 7720,
  "bedId": 88,
  "branchId": 3,
  "admittedAt": "2026-04-23T09:00:00.000Z",
  "dischargedAt": "2026-04-26T11:30:00.000Z"
}
```

### `ping.test`  *(branch or org — caller's choice)*

Synthetic event emitted by the `POST /api/public-api/webhooks/test`
admin endpoint. Use this to validate endpoint reachability and
signature handling before going live. Payload is whatever the
operator passed in (defaults to `{ "hello": "world" }`).

Scope is decided per-call by the admin issuing the test:

- **Branch-scoped admins** always emit it pinned to their own branch
  (org-wide subscribers + that branch's subscribers receive it).
- **Org / super admins** may pass `branchId` in the request body to
  pin the test to a specific branch. If `branchId` is omitted, the
  test event is emitted as **org-wide** and only NULL-branch
  subscribers receive it.

## Subscribing to everything

The literal event name `"*"` matches every event type, including
new ones added in the future. Use with care — your endpoint must be
liberal in what it accepts.

## Naming rules

All event names follow `<resource>.<past-tense-verb>`, lowercase,
dot-separated. Resource is singular. We will never ship a synonym
(`patient_created`, `patientCreated`, `patient:created`) — if you
see one, treat it as a bug and report it.

## Adding new events

Internal contributors: see
[`src/services/public-api/webhook-events.ts`](../src/services/public-api/webhook-events.ts).
Add the constant, document it here, and import it at the emit site.
Hand-typed event names in `emitEvent({ eventType: "..." })` will
fail code review.
