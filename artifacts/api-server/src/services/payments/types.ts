/**
 * Gateway-agnostic types for the payments module.
 *
 * Every gateway-specific adapter (Razorpay, Stripe, Cashfree, ...) implements
 * `GatewayAdapter`. The rest of the HMS only ever talks to the adapter through
 * this interface, so swapping or adding a gateway is a one-file change.
 *
 * Money convention: integer **minor units** (paise for INR, cents for USD)
 * end-to-end. The DB columns are `bigint`, the API accepts integers, and
 * adapters pass integers straight through to the gateway (Razorpay/Stripe
 * also use minor units). This avoids float drift entirely.
 */

import type {
  PaymentGateway,
  PaymentIntent,
  PaymentLinkedEntityType,
} from "@workspace/db";

// Re-export so callers/tests can pull the row type from the same module
// they pull GatewayAdapter from, without reaching into @workspace/db.
export type { PaymentIntent };

export interface CreateOrderInput {
  amount: number;                     // integer minor units (e.g. 49900 = ₹499.00)
  currency: string;                   // ISO-4217, e.g. "INR"
  intentId: number;                   // our internal payment_intents.id
  description?: string;
  metadata?: Record<string, unknown>;
  patient?: {
    id?: number;
    name?: string;
    email?: string;
    phone?: string;
  };
}

export interface CreateOrderResult {
  /**
   * Identifier the gateway returns for this order. Stored on
   * `payment_intents.gateway_order_id` and re-used for the unique index that
   * prevents accidental duplicate orders.
   */
  gatewayOrderId: string;
  /**
   * Public key id the browser SDK / hosted checkout needs (e.g. Razorpay
   * `key_id`, Stripe publishable key). Safe to return to the client.
   */
  publicKeyId: string;
  /**
   * Optional URL the client can redirect to (for hosted-checkout flows).
   * Inline checkout flows leave this null.
   */
  checkoutUrl?: string;
  /**
   * Anything else the client SDK needs (extra fields vary per gateway).
   * Adapters use this to forward gateway-specific session tokens.
   */
  extra?: Record<string, unknown>;
}

export interface ParsedWebhookEvent {
  /**
   * Gateway-side event id (Razorpay `id`, Stripe `id`). MUST be globally
   * unique within the gateway — we use `(gateway, eventId)` for idempotency.
   */
  eventId: string;
  eventType: string;
  /**
   * If the event refers to a specific order/intent we can look up locally,
   * the gateway's order id goes here.
   */
  gatewayOrderId?: string;
  gatewayTxnId?: string;
  gatewayRefundId?: string;
  amount?: number;                    // integer minor units
  currency?: string;
  status?: string;
  method?: string;
  failureReason?: string;
  /**
   * Whatever the gateway's full payload was — stored as-is in
   * `payment_webhook_events.payload` for debugging and re-processing.
   */
  raw: Record<string, unknown>;
}

export interface RefundInput {
  intent: PaymentIntent;
  /** Major units. Omit to refund the full captured amount. */
  amount?: string | number;
  reason?: string;
}

export interface RefundResult {
  gatewayRefundId: string;
  status: "requested" | "processing" | "succeeded" | "failed";
  raw: Record<string, unknown>;
}

export interface VerifyCredentialsResult {
  ok: boolean;
  details?: string;
}

/**
 * Outcome of asking the gateway "what's the current state of this order?"
 * out-of-band — used by the reconcile flow when the webhook never arrives.
 *
 * `status` is normalised to the same vocabulary the rest of the payments
 * module uses internally:
 *   - "succeeded": gateway confirmed capture. Caller should mark the intent
 *     succeeded and (where available) record the transaction.
 *   - "failed":    gateway confirmed terminal failure / decline / cancel.
 *   - "pending":   gateway still processing — no state change to apply.
 *   - "unknown":   gateway returned a response we can't classify (e.g. a
 *     "transaction not found" the gateway emits when the order id was
 *     never registered). Caller should NOT mutate the intent.
 */
export interface ReconcileResult {
  status: "succeeded" | "failed" | "pending" | "unknown";
  /** Gateway-side transaction id (mihpayid / phonepe transactionId) when known. */
  gatewayTxnId?: string;
  amount?: number;                     // integer minor units, when reported
  currency?: string;
  method?: string;
  failureReason?: string;
  /** Raw response body, stored verbatim for audit/debug. */
  raw: Record<string, unknown>;
}

export interface ReconcileInput {
  intent: PaymentIntent;
}

/**
 * Adapter interface that every gateway implementation must satisfy.
 *
 * `creds` carries the resolved-from-secrets credentials. Adapters MUST NOT
 * read env vars directly — the secret-store layer does that and passes only
 * what each adapter declares it needs. This keeps secret access auditable
 * (one place to grep) and makes test-mode injection trivial.
 */
export interface GatewayAdapter {
  readonly gateway: PaymentGateway;

  createOrder(input: CreateOrderInput, creds: GatewayCredentials): Promise<CreateOrderResult>;

  /**
   * Verify the request signature. Receives the *raw* request body bytes so
   * the HMAC matches exactly what the gateway computed — JSON-reparsed bodies
   * cannot be re-serialized identically.
   */
  verifyWebhookSignature(args: {
    rawBody: Buffer;
    headers: Record<string, string | string[] | undefined>;
    creds: GatewayCredentials;
  }): boolean;

  parseWebhookEvent(body: unknown): ParsedWebhookEvent;

  refund(input: RefundInput, creds: GatewayCredentials): Promise<RefundResult>;

  /**
   * Cheap round-trip used by the admin "Verify keys" button. Should hit the
   * gateway with the configured credentials and return ok:true if accepted.
   */
  verifyCredentials(creds: GatewayCredentials): Promise<VerifyCredentialsResult>;

  /**
   * Out-of-band status query — ask the gateway for the current state of a
   * specific order. Used by the reconcile flow when the webhook never
   * arrives or the browser-redirect handoff was lost. Optional: adapters
   * for gateways that have no equivalent endpoint should leave this
   * undefined and the service layer treats reconcile as a no-op.
   */
  reconcileOrder?(input: ReconcileInput, creds: GatewayCredentials): Promise<ReconcileResult>;
}

export interface GatewayCredentials {
  keyId: string;
  keySecret: string;
  webhookSecret: string;
  mode: "test" | "live";
  /**
   * Name of the env-var the keySecret was loaded from (e.g.
   * `PHONEPE_SALT_KEY_NORTH_WING`). Optional — adapters that need to look
   * up *sibling* env vars derived from this name (PhonePe's salt-index
   * companion variable, for example) read it from here. Adapters MUST
   * tolerate it being undefined.
   */
  secretRef?: string;
}

export interface LinkedEntityRef {
  type: PaymentLinkedEntityType;
  id: number;
}
