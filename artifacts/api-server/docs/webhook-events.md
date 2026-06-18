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
| `x-hims-branch-id`         | Branch this subscription is pinned to (matched branch). **Omitted** for org-wide subscriptions. See [Branch semantics](#branch-semantics). |
| `user-agent`               | `HIMS-Webhooks/1.0`                              |

Respond `2xx` within 10 s to acknowledge. Any other status (or
timeout) is retried with exponential backoff. The schedule is up to
**8 attempts** total (1 initial + 7 retries) with delays of 30 s,
1 m, 2 m, 5 m, 15 m, 1 h, 4 h between attempts — about 5 h 24 m of
wall-clock time before the delivery is marked `failed`. Endpoints
that may be down longer than that should be paired with a
reconciliation poll against the v1 read endpoints — see
[Date-range filters](./README.md#date-range-filters) for the shared
`from=` / `to=` rules to bound a catch-up window.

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

## Renames

The following event names were renamed in a previous release and
have now been **retired**. They are no longer accepted by
`POST /api/public-api/webhooks/subscriptions` (or by `PATCH` on an
existing subscription). Subscribing to one of them returns
`HTTP 400` with `code: "retired_webhook_event"` and a payload that
names the canonical replacement so partners get an actionable
diagnostic instead of the generic `unknown_webhook_event`. Existing
subscription rows that still referenced the old names were migrated
to the canonical names during the one-release alias window before
the retirement.

| Retired (rejected) | Canonical replacement |
| ------------------ | --------------------- |
| `billing.posted`   | `bill.created`        |
| `billing.paid`     | `bill.paid`           |

If you receive `code: "retired_webhook_event"` on a subscribe
attempt, swap the rejected name(s) for the canonical replacement and
retry — no other request shape changes.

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

Fires when a bill is finalised (OPD, IPD, pharmacy, lab — all
billing flows route through the same emitter). Drafts do **not**
fire this event; it fires once the bill leaves draft state.

```json
{
  "id": 73210,
  "billNumber": "BILL/2026/B3/0073",
  "patientId": 4821,
  "billType": "OPD_consultation",
  "branchId": 3,
  "netAmount": "1942.50",
  "amountPaid": "0",
  "balanceDue": "1942.50",
  "paymentStatus": "pending",
  "postedAt": "2026-04-23T10:42:11.000Z"
}
```

Currency is INR. Monetary fields are decimal strings to preserve
precision.

### `bill.updated`  *(branch)*

Reserved for future amendments (item added/removed, discount
applied, re-pricing). Not currently emitted; will mirror
`bill.created` plus `updated_at` when wired up. Status-only
transitions to paid are emitted as `bill.paid` instead.

### `bill.paid`  *(branch)*

Fires when a bill transitions to fully paid via the billing engine
payment flow (across cash, card, UPI, cashless, mixed tender).
Partial payments do **not** fire this event — wait for the final
settlement that drops `balanceDue` to `0`.

```json
{
  "id": 73210,
  "billNumber": "BILL/2026/B3/0073",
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

### `billing.cancelled`  *(branch)*

Fires when a bill is voided/cancelled — i.e. when `is_cancelled` flips
to `true`. Covers both billing-manager voids
(`POST /billing/engine/bills/:id/cancel`) and appointment cancellation
flows that cancel the underlying bill
(`POST /billing/appointment/cancel-refund`, both the no-payment and
the refunded paths).

Already-cancelled bills do **not** re-emit: the event only fires on
the `false → true` transition. The `eventId` is
`billing.cancelled:<billId>`, so any retried delivery carries the same
id and consumers can dedupe.

```json
{
  "id": 73210,
  "billNumber": "BILL/2026/B3/0073",
  "patientId": 4821,
  "billType": "OPD_consultation",
  "branchId": 3,
  "netAmount": "1942.50",
  "amountPaid": "0",
  "balanceDue": "0",
  "paymentStatus": "refunded",
  "reason": "Duplicate bill raised in error",
  "cancellationCategory": "duplicate",
  "cancelledBy": 27,
  "cancelledByName": "Dr Asha Rao",
  "cancelledByRole": "billing_manager",
  "cancelledAt": "2026-04-23T16:05:00.000Z"
}
```

`amountPaid`, `balanceDue` and `paymentStatus` reflect the bill state
**after** the cancellation is applied (e.g. cancellations triggered
from the appointment refund flow set `paymentStatus` to `refunded`
and zero out `balanceDue`). When the cancellation also issues a
refund receipt, the refund itself is delivered as a separate
`billing.refunded` event in addition to this one. `reason` is the
free-text reason captured at cancel time (often blank or a generic
phrase like `"Appointment cancelled"`). `cancelledBy` is the user id
that performed the cancel, or `null` when the cancel was triggered
by a system flow without a logged-in actor.

`cancelledByName` and `cancelledByRole` are the resolved display name
and HIMS role (`billing_manager`, `org_admin`, etc.) of the canceller,
so partner dashboards don't have to translate the user id themselves.
Both fall back to `null` when the user record is missing or no logged-in
actor performed the cancel.

The same `cancelledByName` and `cancelledByRole` fields are also returned
by the bill read endpoint (`GET /billing/engine/bills/:id`) so partners
reconciling a webhook delivery against the read API see the same shape
on both surfaces. On bills that have never been cancelled, both fields
are `null`.

`cancellationCategory` is a short controlled vocabulary derived from
the free-text reason (or set explicitly by the originating flow):

| Value                    | When it's used                                                                 |
| ------------------------ | ------------------------------------------------------------------------------ |
| `duplicate`              | Reason mentions "duplicate" / "dup" (operator marked it as a re-keyed bill).   |
| `appointment_cancelled`  | Cancel originated from the appointment cancel/refund flow.                     |
| `patient_request`        | Reason mentions a patient request ("at patient's request", etc.).              |
| `other`                  | No keyword matched, or reason was blank.                                       |

The vocabulary is intentionally small and stable — new categories will
be added in future releases, but existing values will not be renamed
or removed. Treat `cancellationCategory` as forward-compatible: handle
unknown values as `other`.

**Org-defined categories.** Org admins can also maintain a per-org
phrase → category mapping table from the admin UI under
*Webhooks → Cancellation phrase mappings*. When a cancel reason matches
one of those phrases (case-insensitive substring; longest match wins),
that mapping wins over the built-in keyword list and the configured
category — which may be one of the built-ins or a custom slug
(`re_billed`, `wrong_dept`, `walked_out`, …) — is sent on the wire.
Mapping changes take effect on the next emit without a deploy.
Consumers should therefore treat any unknown value as `other` and not
hard-code the closed list above.

Fan-out is pinned to the bill's branch (branch-pinned subscribers
for that branch + org-wide subscribers receive it).

### `billing.payment_received`  *(branch)*

Fires once for **every** successful receipt recorded by the billing
engine payment flow (`POST /billing/engine/payments`). Unlike
`bill.paid` (which only fires on full settlement), this event is
emitted for *each* receipt in the request — useful for cashless and
corporate flows that need to reconcile partial settlements in real
time. Receipts with a non-positive amount are skipped.

```json
{
  "receiptId": 9912,
  "receiptNumber": "RCP-2026-0009912",
  "billId": 73210,
  "billNumber": "INV-2026-0073210",
  "patientId": 4821,
  "billType": "OPD_consultation",
  "branchId": 3,
  "paymentMode": "card",
  "amount": "500.00",
  "cardLast4": "4242",
  "isAdvancePayment": false,
  "netAmount": "1942.50",
  "amountPaid": "500.00",
  "balanceDue": "1442.50",
  "paymentStatus": "partial",
  "receivedAt": "2026-04-23T11:01:12.000Z"
}
```

`amountPaid`, `balanceDue` and `paymentStatus` reflect the bill state
**after** this receipt is applied (running totals when multiple
receipts are submitted in one request). `cardLast4` is the only card
detail ever included — full PAN is never emitted. The `eventId` is
`billing.payment_received:<receiptId>`, so retries deliver the same
id and consumers can dedupe.

### `billing.refunded`  *(branch)*

Fires when a previously recorded receipt is reversed via the
billing-engine receipt reversal flow (`POST
/billing/engine/receipts/:id/cancel`). One event per reversed
receipt. Reversals of zero-amount receipts are skipped.

```json
{
  "originalReceiptId": 9912,
  "originalReceiptNumber": "RCP-2026-0009912",
  "reversalReceiptNumber": "RCP-2026-0009920",
  "billId": 73210,
  "billNumber": "INV-2026-0073210",
  "patientId": 4821,
  "billType": "OPD_consultation",
  "branchId": 3,
  "paymentMode": "card",
  "amount": "500.00",
  "cardLast4": "4242",
  "netAmount": "1942.50",
  "amountPaid": "0",
  "balanceDue": "1942.50",
  "paymentStatus": "pending",
  "reason": "Card chargeback",
  "cancelledByName": "Dr Asha Rao",
  "cancelledByRole": "billing_manager",
  "refundedAt": "2026-04-23T15:22:00.000Z"
}
```

`amount` is the absolute value of the refunded amount (always
positive). `amountPaid`, `balanceDue` and `paymentStatus` reflect
the bill state **after** the refund is applied. The `eventId` is
`billing.refunded:<originalReceiptId>`, keyed off the original
receipt so re-deliveries are idempotent.

`cancelledByName` and `cancelledByRole` are the resolved display name
and HIMS role (`billing_manager`, `org_admin`, etc.) of the user that
reversed the payment via `POST /billing/engine/receipts/:id/cancel`, so
partners reconciling a refund against the webhook don't have to translate
the raw user id themselves. This mirrors the `cancelledByName` /
`cancelledByRole` fields on `billing.cancelled`. Both fall back to `null`
when the canceller's user record is missing.

Mirroring the bill cancellation note above, the receipt read
endpoints (`GET /billing/engine/receipts` and
`GET /billing/engine/receipts/:id`) also return `cancelledByName` and
`cancelledByRole` for receipts that have been reversed via the
receipt-cancel flow. They are the resolved display name and HIMS role
(`billing_manager`, `org_admin`, etc.) of the user that performed the
reversal, so partner dashboards reconciling a refund don't have to
translate the raw `cancelled_by` user id themselves. Both fields are
`null` on receipts that have never been cancelled, and on cancelled
receipts whose `cancelled_by` user record is missing.

By default the list endpoint (`GET /billing/engine/receipts`) returns
only active receipts — cancelled (reversed) receipts are hidden so
existing dashboards don't suddenly surface reversals. To reconcile
reversals on the read side, pass `status=cancelled` to list only
reversed receipts, or `status=all` to list both active and cancelled
(`includeCancelled=true` is an alias for `status=all`). The
`cancelledByName` / `cancelledByRole` fields are populated on the
cancelled rows returned by these opt-in views. The single-receipt
endpoint (`GET /billing/engine/receipts/:id`) is unaffected and always
returns the receipt regardless of cancellation state.

### `ipd.advance_deposit.received`  *(branch)*

Fires when an IPD advance deposit is collected — covers all three
intake paths: pre-admission deposits against a bed-blocking request
(`POST /ipd/bed-blocking/:id/pay`), the initial admission deposit
(`POST /ipd/deposits`), and subsequent top-ups
(`POST /ipd/deposits/topup`). Unlike `billing.payment_received`,
these receipts have `bill_id = NULL` because the patient bill does
not exist yet at the time of collection — partners should book the
inflow against the admission and reconcile against the final bill
that lands at discharge (both share the same `admissionId`).

```json
{
  "depositId": 1234,
  "depositNumber": "ADV/2026/B3/0001",
  "depositType": "admission",
  "patientId": 4821,
  "admissionId": 88,
  "bedBlockingId": null,
  "branchId": 3,
  "amount": "5000.00",
  "paymentMode": "upi",
  "paymentReference": "TXN-XYZ",
  "receiptId": 9001,
  "receiptNumber": "RCP/2026/B3/0044",
  "depositBalanceAfter": "5000",
  "receivedAt": "2026-04-23T11:00:00.000Z"
}
```

`depositType` is one of `pre_admission`, `admission`, or `topup`.
Pre-admission deposits carry `admissionId: null` and a non-null
`bedBlockingId` — once the patient is admitted, subsequent
`admission.created` events will share the same `patientId`.
`depositBalanceAfter` is the running ledger balance after the entry
is applied; it is `null` for pre-admission deposits because no
admission ledger exists yet. Receipts with non-positive amounts are
skipped. The `eventId` is `ipd.advance_deposit.received:<depositId>`,
so retries deliver the same id and consumers can dedupe.

### `ipd.advance_deposit.applied`  *(branch)*

Fires when an accumulated IPD advance deposit is *applied* against the
patient's final bill at discharge, via
`POST /ipd/discharge-billing/clearance`. The handler nets the running
deposit-ledger balance against the running bill total, writes an
`adjustment` entry to `ipd_deposit_ledger`, and then emits this event.
Whereas `ipd.advance_deposit.received` signals money coming in, this
signals the money being consumed by the bill, so partners can close
out the admission without polling the deposit ledger.

```json
{
  "admissionId": 88,
  "patientId": 4821,
  "branchId": 3,
  "amountApplied": "5000.00",
  "runningBillTotal": "8000.00",
  "residualDepositBalance": "0",
  "appliedAt": "2026-04-25T08:00:00.000Z"
}
```

`amountApplied` is the deposit amount netted against the bill
(`min(depositBalance, runningBillTotal)`). `runningBillTotal` is the
final bill total the deposit was applied against.
`residualDepositBalance` is the deposit left over once the bill is
settled (`max(0, depositBalance - runningBillTotal)`); when positive it
is the amount that becomes refundable to the patient (later confirmed by
an `ipd.advance_deposit.refunded` event once the refund is processed).
`appliedAt` is the originating discharge timestamp when present, else
the time the clearance was processed. The event is **skipped** when
`amountApplied` is zero — i.e. there were no running-bill charges to
apply the deposit against. Clearance is processed once per admission
(re-runs are short-circuited), so the `eventId` is
`ipd.advance_deposit.applied:<admissionId>` and consumers can dedupe.

### `ipd.advance_deposit.refunded`  *(branch)*

Fires when an IPD advance deposit refund is processed — i.e. the
refund row transitions from `approved` to `processed` via
`PATCH /ipd/refunds/:id` with `action: "process"`. This is the
moment the money actually leaves and a `refund` entry is written to
the deposit ledger; the earlier `requested` / `approved` lifecycle
states and the post-processing `collected` / `unclaimed` transitions
do not change the deposit balance and are not emitted.

```json
{
  "refundId": 55,
  "admissionId": 88,
  "patientId": 4821,
  "branchId": 3,
  "amount": "1500.00",
  "refundMode": "bank_transfer",
  "refundReference": "NEFT-001",
  "reason": "Excess deposit after discharge",
  "processedBy": 27,
  "depositBalanceAfter": "0",
  "refundedAt": "2026-04-25T09:30:00.000Z"
}
```

`amount` is the absolute value of the refunded amount (always
positive — negative inputs are normalised to mirror the
`billing.refunded` convention). `depositBalanceAfter` is the running
ledger balance after the refund row is applied, floored at zero to
mirror the ledger. Refunds with a zero, null, or non-numeric amount
are skipped. The `eventId` is `ipd.advance_deposit.refunded:<refundId>`,
keyed off the refund row so re-deliveries on retried `process`
actions are idempotent.

### `visit.cancelled`  *(branch)*

Fires when an OPD visit transitions to status `cancelled`. Same
payload shape as `visit.created` plus `cancelledAt` and an optional
`reason` (currently always `null`; reserved for future cancellation
notes).

### `lab.result.finalised`  *(branch)*

Fires when a lab report is marked `completed` (results entered and
locked). Does **not** fire on intermediate status changes such as
`sample_collected` or `in_progress`. Result values are not included
in the payload — fetch them via the v1 read endpoints (see
[Date-range filters](./README.md#date-range-filters) if you need to
backfill a window).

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
  "careLevel": "icu",
  "admittedAt": "2026-04-23T09:00:00.000Z"
}
```

`careLevel` is the acuity tier of the admitting bed's ward, derived
the same way as `oldCareLevel` / `newCareLevel` on
`admission.transferred` (see that event for the full vocabulary and
keyword-matching table). It lets partners reconcile acuity at
admission (e.g. "patient just admitted into ICU") without looking up
the bed → ward themselves. Bed-less admissions emit `careLevel: null`.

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
  "careLevel": "general",
  "admittedAt": "2026-04-23T09:00:00.000Z",
  "dischargedAt": "2026-04-26T11:30:00.000Z"
}
```

`careLevel` is the acuity tier of the bed the patient occupied at
discharge time, derived the same way as the care-level fields on
`admission.transferred` (see that event for the full vocabulary and
keyword-matching table). It lets partners record the acuity the
patient was discharged from (e.g. "patient was in ICU at discharge")
without looking up the bed → ward themselves. Admissions with no bed
at discharge emit `careLevel: null`.

### `admission.transferred`  *(branch)*

Fires when an in-stay admission is reassigned to a different bed via
`PATCH /ipd/admissions/:id` (the bed-reassignment branch). Captures
both intra-ward bed swaps (e.g. ICU → ICU bed change), inter-ward
moves (e.g. ICU step-down to general ward), and inter-branch
transfers when the new bed lives in a different branch. Status-only
edits or other field updates that leave `bedId` unchanged do **not**
emit this event.

Fan-out: subscribers pinned to the **old** branch always receive
this event, plus org-wide (NULL-branch) subscribers. For
**inter-branch transfers** — where `oldBranchId` and `newBranchId`
are both non-null and different — subscribers pinned to the
**new (destination)** branch also receive it, so partners can
react to incoming patients without needing an org-wide
subscription. A subscription that somehow matched both branches
still receives the event exactly once (delivery is keyed on
`(subscription, eventId)`), and org-wide subscribers continue to
receive it exactly once. `oldBranchId` or `newBranchId` may be
`null` for bed-less or org-scoped admissions; in that case
fan-out falls back to the originating branch (or org-wide if both
are null).

**Routing on the matched branch:** because a single partner endpoint
may sit behind two branch-pinned subscriptions (one for the old
branch, one for the new), an inter-branch transfer can land on that
endpoint twice. The `x-hims-branch-id` header tells you *which*
subscription matched each delivery — it carries the branch the
receiving subscription is pinned to, which for this event equals
`oldBranchId` on the old-branch delivery and `newBranchId` on the
new-branch delivery. Route on the header rather than the payload's
`oldBranchId`/`newBranchId` when you need to distinguish the two
copies. Org-wide (NULL-branch) subscribers have no matched branch,
so the header is **omitted** for their delivery (fall back to the
payload's branch ids).

```json
{
  "id": 312,
  "patientId": 4821,
  "doctorId": 17,
  "caseId": 7720,
  "oldBedId": 88,
  "newBedId": 142,
  "oldBranchId": 3,
  "newBranchId": 5,
  "oldCareLevel": "icu",
  "newCareLevel": "general",
  "careLevelChanged": true,
  "admittedAt": "2026-04-23T09:00:00.000Z",
  "transferredAt": "2026-04-24T14:20:00.000Z"
}
```

`oldCareLevel` and `newCareLevel` are a derived acuity-tier vocabulary
so partners that only care about ICU step-up / step-down (and similar
acuity changes) can filter without diffing bed metadata themselves.
The level is derived from the bed's ward name; ward names are
free-text in HIMS, so resolution happens in two stages:

1. **Per-org ward mappings (admin-defined).** Org admins maintain a
   ward-name → care-level table under *Webhooks → Ward care-level
   mappings* (`/admin/webhooks/ward-care-levels`). Each row maps a
   case-insensitive substring of the ward name to a care level (one of
   the built-ins below, or a custom slug the admin invents). When
   several patterns match, the longest one wins. This table is
   consulted **first**, so a ward named "Critical Care Unit" or
   "Step-Down Unit" can be classified correctly without a HIMS deploy —
   changes take effect on the next transfer.
2. **Built-in keyword matcher (fallback).** When no org mapping
   matches, HIMS falls back to the broad keyword heuristics below.

| Value       | Matched when the ward name contains…                        |
| ----------- | ----------------------------------------------------------- |
| `icu`       | `icu` or `intensive care` (NICU / PICU also map to `icu`).  |
| `hdu`       | `hdu` or `high dependency`.                                 |
| `recovery`  | `recovery`, `post-op`, `post op`, or `postop`.              |
| `emergency` | `emergency` or `casualty`.                                  |
| `general`   | Anything else with a ward name (the default tier).          |
| `null`      | Bed-less side of the transfer (no ward to derive from).     |

`careLevelChanged` is the boolean shortcut: `true` when
`oldCareLevel !== newCareLevel`. Use it to short-circuit subscribers
that only care about ICU step-up / step-down — intra-ward bed swaps
emit with `careLevelChanged: false` and can be dropped client-side.

The built-in vocabulary is intentionally small and stable — new tiers
may be added in future releases, but existing values will not be
renamed or removed. Org-defined custom slugs (from the mapping table)
also flow through verbatim, so partners should treat any **unknown
value as `general`**.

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

<a id="response-headers"></a>
## Response headers HIMS persists

When your endpoint replies to a delivery, HIMS captures the response so
admins can see it in the delivery drawer. The body is stored verbatim
(capped at 8 KB) but **response headers are passed through a strict
allow-list** before they hit our database — anything outside the list
below is dropped silently and will never appear in the admin UI.

The allow-list is intentionally narrow: it avoids storing cookies,
auth tokens, or any bearer credential a partner might echo back, and
keeps the deliveries table small.

| Header               | Why it's kept                                    |
| -------------------- | ------------------------------------------------ |
| `content-type`       | Lets admins recognise JSON vs. HTML error pages  |
| `content-length`     | Quick sanity check vs. the captured body         |
| `date`               | Partner-side wall-clock for correlating with logs |
| `server`             | Which gateway/runtime answered (e.g. `nginx`)    |
| `retry-after`        | Honoured for `429` / `503` retry hints           |
| `x-request-id`       | Generic correlation id used by most partners    |
| `x-correlation-id`   | Same role as `x-request-id`, different convention |
| `x-trace-id`         | Distributed-tracing id (Jaeger/OpenTelemetry)    |
| `x-amzn-requestid`   | AWS API Gateway / Lambda correlation id          |

Header names are matched case-insensitively. Individual values are
truncated to 512 characters with a trailing `…`.

**Dropped header names are visible in the drawer.** When your endpoint
returns headers that fall outside the allow-list, HIMS records the
*names* of the dropped headers (without their values) on the delivery
row and surfaces them under the Response headers block as
"Also returned but not stored: x-debug-trace, set-cookie, …". Use this
to confirm HIMS specifically saw a header you sent for triage —
without it ever leaving the allow-list. Up to 32 distinct dropped
header names are recorded per delivery; values are never stored.

If you need to send a custom triage header back to HIMS for debugging,
**re-use one of the correlation headers above** (`x-request-id` is the
safest default). A header with any other name — including
`x-debug-id`, `x-partner-foo`, or vendor-prefixed ones — will be
discarded by the flusher and admins will not see it in the drawer
even though your endpoint returned it.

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
