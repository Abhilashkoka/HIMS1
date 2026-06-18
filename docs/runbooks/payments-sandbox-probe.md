# Payments sandbox probe — PayU & PhonePe

> Run this before flipping any tenant from **test** to **live** for PayU or
> PhonePe. The unit tests cover signature math and event normalisation, but
> they do not exercise the gateway over the wire. This runbook validates
> the env-var contract, the network path, and the webhook delivery path
> end-to-end against the real sandboxes:
>
> - PayU sandbox: `https://test.payu.in`
> - PhonePe sandbox: `https://api-preprod.phonepe.com/apis/pg-sandbox`
>
> The full happy-path you need to walk for **each** gateway:
>
> 1. **Verify Keys** returns `ok` from the admin Payment Gateways page.
> 2. **Create order** — POST `/api/payments/intents` succeeds and returns a
>    checkout URL (PayU) or hosted-pay URL (PhonePe).
> 3. **Complete payment** in a browser using the gateway's test
>    instruments (test card / sandbox UPI handle).
> 4. **Webhook arrives** — the captured `payment.captured` event shows up
>    in `/api/payments/webhook-events` and the intent flips to
>    `succeeded`.
> 5. **Issue partial refund** — POST `/api/payments/intents/:id/refund`
>    with `amount` < captured amount succeeds.
> 6. **Refund webhook arrives** — a `refund.processed` event appears and
>    the refund row flips to `succeeded`.

---

## 0. Prerequisites

You will need:

- An **admin** login for the tenant you are probing (the verify, intents,
  and refund endpoints are gated by `requireRbac("admin"/"billing", …,
  "edit"/"create")`).
- A **publicly reachable HTTPS URL** for the API. Both PayU and PhonePe
  refuse to call back to `localhost` or to a non-TLS endpoint.
  - On Replit, use the dev preview domain (`$REPLIT_DEV_DOMAIN`) for
    sandbox, and the published `$REPLIT_DOMAINS` host once you go live.
- The webhook URL whitelisted in **both** dashboards:
  - PayU dashboard → *Integration Details → Webhooks* →
    `https://<your-host>/api/payments/webhooks/payu`
  - PhonePe dashboard → *Developer Settings → Server-to-Server callback*
    → `https://<your-host>/api/payments/webhooks/phonepe`
- Sandbox API credentials pasted into Replit Secrets (the admin UI only
  stores the *name* of the env var — the value lives in Secrets):

  | Gateway | Required env vars |
  | --- | --- |
  | PayU    | `PAYU_MERCHANT_KEY` (also paste in admin UI's Key Id), `PAYU_MERCHANT_SALT`, `PAYU_WEBHOOK_SECRET` |
  | PhonePe | `PHONEPE_SALT_KEY`, `PHONEPE_SALT_INDEX` (default `1`), `PHONEPE_WEBHOOK_SECRET` |

  PayU and PhonePe both happen to use the same value for the API secret
  and the webhook secret on most accounts; the env vars are separate so
  admins can rotate either independently.
- The gateway row saved on the admin Payment Gateways page with
  `mode = test` and `enabled = true`.

You will also need a session cookie or bearer token for the admin/billing
user. The probe script accepts either via `--auth` (see below).

---

## 1. Run the probe script

The repo ships a one-shot helper that automates every step that doesn't
require a human at a browser. From the workspace root:

```bash
pnpm --filter @workspace/scripts run payments-sandbox-probe -- \
  --base-url "https://$REPLIT_DEV_DOMAIN" \
  --gateway payu \
  --auth "Bearer $ADMIN_TOKEN" \
  --amount 49900
```

(repeat with `--gateway phonepe`)

What it does, in order:

1. **POST `/payments/gateways/:gateway/verify`** — exercises the same
   path the admin UI's *Verify Keys* button hits. Asserts `ok: true`.
2. **POST `/payments/intents`** — creates an intent, prints the
   `gatewayOrderId`, the `checkoutUrl`, and (for PayU) the form fields
   you need to POST.
3. **Pauses** with the checkout URL printed. Open it in a browser, pay
   with a sandbox instrument, and come back.
4. **Polls `GET /payments/intents/:id`** until `status = succeeded` or
   the timeout fires. This is what tells you the webhook landed and
   was processed.
5. **POST `/payments/intents/:id/refund`** with `amount = floor(captured / 2)`.
6. **Polls `GET /payments/intents/:id`** until the refund row flips to
   `succeeded`. This confirms the refund webhook landed too.
7. **GET `/payments/webhook-events?gateway=…`** and prints the most
   recent matching events for an at-a-glance audit.

Pass `--skip-refund` if you only want to validate the create + webhook
half, e.g. when probing a freshly-rotated salt before any live charges
have happened.

---

## 2. Step-by-step (no script)

You can do every step by hand if the script is unavailable.

### 2.1 Verify Keys

```bash
curl -X POST "$BASE/api/payments/gateways/payu/verify" \
  -H "Authorization: $AUTH" -H "Content-Type: application/json" \
  -d '{}'
# Expect: { "ok": true, "details": "Connected (mode: test). …" }
```

```bash
curl -X POST "$BASE/api/payments/gateways/phonepe/verify" \
  -H "Authorization: $AUTH" -H "Content-Type: application/json" \
  -d '{}'
# Expect: { "ok": true, "details": "Connected (mode: test). PhonePe said: TRANSACTION_NOT_FOUND" }
```

`{ ok: false, details: "PayU rejected the credentials: invalid Hash" }`
or `… (401)` for PhonePe means the salt/merchant key is wrong or out of
sync between the env var and the dashboard.

### 2.2 Create an intent

```bash
curl -X POST "$BASE/api/payments/intents" \
  -H "Authorization: $AUTH" -H "Content-Type: application/json" \
  -d '{
    "amount": 49900,
    "currency": "INR",
    "gateway": "payu",
    "description": "sandbox probe",
    "patient": { "name": "Probe Patient", "email": "probe@example.invalid", "phone": "9999999999" },
    "metadata": {
      "successUrl": "https://'"$REPLIT_DEV_DOMAIN"'/payments/return?status=ok",
      "failureUrl": "https://'"$REPLIT_DEV_DOMAIN"'/payments/return?status=fail"
    }
  }'
```

For PhonePe, replace the `metadata` block with:

```json
"metadata": {
  "redirectUrl": "https://<host>/payments/return?status=ok",
  "callbackUrl": "https://<host>/api/payments/webhooks/phonepe"
}
```

Take note of the returned `intentId`. The response also carries either a
`checkoutUrl` (PhonePe) or a `checkoutUrl + extra.formFields` pair
(PayU) — see the gateway-specific notes below for what to do with each.

### 2.3 Complete the payment in a browser

#### PayU

PayU's sandbox does **not** redirect from a `GET` of `_payment` — the
endpoint is a **form POST** target. Build a tiny HTML page that POSTs
the `extra.formFields` you got back, e.g. paste this into a scratch
file and open it in a browser:

```html
<form action="https://test.payu.in/_payment" method="POST" id="f">
  <!-- one <input type="hidden" name="…" value="…"> per field returned in extra.formFields -->
</form>
<script>document.getElementById('f').submit();</script>
```

PayU sandbox test instruments:

| Method | Test value |
| --- | --- |
| Card  | `5123 4567 8901 2346`, exp `05/2026`, CVV `123`, OTP `123456` |
| UPI   | `success@payu` (any non-empty handle works in test mode) |

#### PhonePe

PhonePe's response carries a hosted-pay URL in
`data.instrumentResponse.redirectInfo.url`. Open it directly in a
browser. PhonePe sandbox test instruments:

| Method | Test value |
| --- | --- |
| UPI   | Any random handle and click "Pay" — preprod auto-approves. |
| Debit card | `4242 4242 4242 4242`, exp `12/26`, CVV `936`, OTP `123456` |

### 2.4 Confirm the webhook landed

```bash
curl "$BASE/api/payments/intents/<intentId>" -H "Authorization: $AUTH"
# Expect: intent.status == "succeeded", a non-null gateway_txn_id,
# and a row in transactions[] with status == "captured".

curl "$BASE/api/payments/webhook-events?gateway=payu&limit=5" \
  -H "Authorization: $AUTH"
# Expect: a recent payment.captured event whose gatewayOrderId matches
# the intent.gatewayOrderId you just created.
```

If the intent stays `requires_action` and no webhook event shows up
within ~60s, jump to *Troubleshooting* below.

### 2.5 Issue a partial refund

```bash
curl -X POST "$BASE/api/payments/intents/<intentId>/refund" \
  -H "Authorization: $AUTH" -H "Content-Type: application/json" \
  -H "Idempotency-Key: probe-$(date +%s)" \
  -d '{ "amount": 24950, "reason": "sandbox probe partial refund" }'
```

The response should include `refund.status: "processing"` immediately;
poll the intent a few seconds later and the same refund row should have
flipped to `succeeded`:

```bash
curl "$BASE/api/payments/intents/<intentId>" -H "Authorization: $AUTH" \
  | jq '.refunds[-1]'
```

---

## 3. Quirks discovered during probing

These are folded into the adapters and/or this runbook — **don't strip
them out** when refactoring.

### PayU

- **Webhook is form-encoded by default, JSON on some accounts.** The
  PayU adapter sniffs (`text.startsWith('{')`) and handles both. If you
  add a new field to the reverse-hash input, add it to *both*
  branches in `parsePayuBody`.
- **Reverse-hash has 11 trailing pipes** between the last `udf` and the
  salt — that's six empty udf6..udf10 plus one extra empty slot, exactly
  as documented. Six `||||||` plus the leading separator after udf5
  totals eleven characters. Double-check this by hand any time you
  touch `computeReverseHash`.
- **`additionalCharges` is PREPENDED** to the reverse-hash input when
  present. Many integrations miss this and see intermittent verify
  failures only on EMI / surcharge transactions.
- **`txnid` is capped at ~25 chars.** The adapter mints
  `int_<intentId>_<rand>` and slices to 25; long intent ids will lose
  some of the random suffix. Today this is fine because intent ids are
  small integers, but be aware if you ever switch to UUIDs.
- **PayU sandbox requires `surl` and `furl`.** If you POST the form
  without them PayU returns a generic "Mandatory parameter missing"
  error from the *_payment* page rather than from the API, which is
  easy to misread. Always pass them in `metadata.successUrl` /
  `metadata.failureUrl`.
- **The dashboard whitelists the webhook URL by exact match.** You
  cannot use a `*.replit.dev` wildcard — every preview-host change
  needs a fresh entry, which is why production probing should be done
  against the deployed `$REPLIT_DOMAINS` host, not the dev preview.

### PhonePe

- **Salt index lookup is per-secret-ref**, see
  `phonepe-adapter.ts::resolveSaltIndex`. Org-wide rows look up
  `PHONEPE_SALT_INDEX`; per-branch rows look up the suffixed variant
  (e.g. `PHONEPE_SALT_INDEX_NORTH_WING`) and fall back to the bare one,
  then to `"1"`. If you rotate keys for one branch make sure both
  matching env vars (`PHONEPE_SALT_KEY_<BRANCH>` and
  `PHONEPE_SALT_INDEX_<BRANCH>`) are updated together.
- **Webhook X-VERIFY uses a different formula than outbound calls.**
  Outbound: `sha256(base64Payload + apiPath + saltKey)`. Webhooks:
  `sha256(base64Payload + saltKey)` — no `apiPath`. Don't try to
  unify these.
- **The webhook adapter requires the salt index in the header to match
  what's configured.** If the dashboard sends a stale salt index after
  rotation, every webhook 401s. Symptom: a flood of HTTP 400s in the
  webhook-events log with `processedStatus = "rejected"`. Fix: update
  `PHONEPE_SALT_INDEX` (or its branch variant) to whatever the
  dashboard now sends.
- **PhonePe sandbox occasionally returns `TRANSACTION_NOT_FOUND` even
  for txns that were just created.** This is a sandbox-side delay,
  not a bug. Wait ~10s before retrying the status call. The probe
  script's poll loop already handles this.
- **`merchantTransactionId` is reused as the refund id prefix.** The
  refund call mints a separate `rfd_<id>_<rand>` and slices to 32
  chars; PhonePe rejects refund txn ids that collide with the original.
  Don't shortcut this.

### Both

- **The webhook receiver tries every enabled gateway row in the org and
  matches on signature.** This means if you have two PayU rows with
  different salts (one for each branch) a webhook signed with branch
  A's salt will be attributed to branch A even though the URL is the
  same. Test this explicitly when you onboard a new branch.
- **`/payments/webhooks/:gateway` returns 200 even when the signature
  fails** (as a row inserted with `processedStatus = "rejected"`),
  because both gateways aggressively retry on non-2xx. Use the
  `processedStatus` and `processingError` columns in
  `payment_webhook_events` to distinguish "received and verified" from
  "received but rejected".

---

## 4. Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| `verifyCredentials` returns `ok: false … invalid Hash` | The env var with the salt is set to a different value than the dashboard. Re-paste the merchant salt / salt key into Replit Secrets. |
| `verifyCredentials` returns `ok: false … (401)` (PhonePe) | Either the salt key is wrong, or the salt index env var doesn't match what the dashboard currently signs with. |
| `createOrder` succeeds but no webhook arrives within 60s | Webhook URL not whitelisted in the dashboard, or the URL points at the dev preview while you've redeployed (and the host changed). Whitelist the *current* `$REPLIT_DEV_DOMAIN` (or the published `$REPLIT_DOMAINS` host). |
| Webhook arrives but the intent stays `requires_action` | Signature failed: check `processed_status`/`processing_error` on `payment_webhook_events`. The body either matched a different secret (multi-branch tenant) or the salt was rotated and the env var is stale. |
| Refund returns `Cannot refund: no PayU mihpayid recorded` | The `payment.captured` webhook hasn't landed yet. Wait for it before refunding, or fix the webhook URL whitelist (see above). |
| Refund returns `Cannot refund: no PhonePe merchantTransactionId recorded` | The intent was never created against PhonePe (likely failed in `createOrder`). Re-run from step 2. |
| Refund webhook arrives but the refund row stays `requested` | Same signature/secret issue as above; the row will only flip to `succeeded` if the webhook is verified. Inspect `payment_webhook_events` for the rejected row. |

---

## 5. After the probe

- If anything in step 3 surprised you, fold it back into either the
  adapter source or this runbook so the next operator finds it. The
  unit tests in `tests/services/payments/` are the right home for new
  signature edge cases.
- Update the `lastVerifiedStatus` is automatic — but record the date
  and operator name in the gateway's audit log entry so future
  rotations have a paper trail.
- Only after every step above passes for **both** gateways should you
  flip the row's `mode` from `test` to `live` and re-run *Verify Keys*
  one more time against the live endpoint. The live URLs
  (`https://secure.payu.in`, `https://api.phonepe.com/apis/hermes`) are
  baked into the adapters; you don't need to change anything else.

---

## 6. Enforcement: live mode is gated on a fresh probe

As of Task #862, the test → live flip is **enforced**, not just
documented. For the probe-gated gateways (**PayU** and **PhonePe**),
`PUT /api/payments/gateways/:gateway` rejects a switch to `mode: "live"`
with **HTTP 422** (`code: "SANDBOX_PROBE_REQUIRED"`) unless a
*successful sandbox probe* has been recorded for that gateway scope
(org + branch) within the freshness window.

- **What counts as a recorded probe:** a row in
  `payments_sandbox_probes` capturing the operator, timestamp, captured
  amount, and refunded amount, scoped to the gateway settings row.
- **How it gets recorded:**
  - The `payments-sandbox-probe` script records one automatically after
    the refund webhook lands (step 8 in its output). If recording fails
    it warns but does not fail the run — live mode simply stays blocked.
  - Admins can record a manual attestation from the **Payment Gateways**
    page via the **Record sandbox probe** button.
  - Programmatically:
    `POST /api/payments/gateways/:gateway/sandbox-probe`
    `{ branchId, capturedAmount, refundedAmount, intentId?, notes? }`
    (amounts in integer **minor units** — paise/cents).
- **Freshness window:** 30 days by default, configurable via the
  `PAYMENTS_SANDBOX_PROBE_MAX_AGE_DAYS` env var. A probe older than the
  window is reported as `stale` and no longer satisfies the guard.
- **Inspecting status:**
  `GET /api/payments/gateways/:gateway/sandbox-probe?branchId=<id>`
  returns the latest probe, recent history, and a `fresh` / `stale` /
  `missing` classification. The Payment Gateways page surfaces the same
  status inline as a badge (date + operator).
- **Scope notes:** the guard only fires on the *transition into* live
  (an already-live row can still be edited even if its probe later goes
  stale) and only for PayU/PhonePe. Razorpay and Stripe have no sandbox
  probe path and are not gated.
