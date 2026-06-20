/**
 * High-level payments service: create intents, ingest webhooks, issue refunds.
 *
 * The route layer in `routes/payments.ts` is a thin wrapper; all business
 * logic, idempotency, and DB writes live here so they can be unit-tested
 * independently of HTTP.
 *
 * Money convention: integer minor units (paise/cents) end-to-end. See
 * `lib/db/src/schema/payments.ts` for the rationale.
 */

import { and, eq, inArray, lt, sql } from "drizzle-orm";
import {
  db,
  paymentIntentsTable,
  paymentRefundsTable,
  paymentTransactionsTable,
  paymentWebhookEventsTable,
  paymentsGatewaySettingsTable,
  type PaymentGateway,
  type PaymentIntent,
} from "@workspace/db";
import { resolveGateway } from "./gateway-router";
import { readSecretOptional } from "./secret-store";
import type {
  GatewayAdapter,
  GatewayCredentials,
  LinkedEntityRef,
  ParsedWebhookEvent,
} from "./types";

type WebhookHeaders = Record<string, string | string[] | undefined>;

/**
 * Collapse Node's `IncomingHttpHeaders` (whose values may be `string[]` or
 * `undefined`) into a flat `Record<string,string>` we can persist as jsonb and
 * hand back to an adapter's `verifyWebhookSignature` on replay.
 */
export function normalizeWebhookHeaders(
  headers: WebhookHeaders,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (v == null) continue;
    out[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : v;
  }
  return out;
}

/**
 * Run the gateway's HMAC check against every enabled, fully-configured
 * settings row for that gateway — the first whose webhook secret produces a
 * matching signature wins, and we return its tenant attribution. Returns
 * `null` when nothing matches (not configured, or signature mismatch).
 *
 * This is the single source of truth for "is this webhook authentic?" — used
 * both by the live receiver (`routes/payments.ts`) on first delivery and by
 * {@link replayWebhookEvent}, so a replay can NEVER process a payload that the
 * live path would have rejected.
 */
export interface WebhookVerificationResult {
  /** Tenant attribution of the settings row whose secret matched, else null. */
  matched: { orgId: number | null; branchId: number | null } | null;
  /** How many enabled rows existed for this gateway (for "not configured" vs "bad signature"). */
  candidateCount: number;
}

export async function verifyWebhookAgainstSettings(args: {
  gateway: PaymentGateway;
  adapter: GatewayAdapter;
  rawBody: Buffer;
  headers: WebhookHeaders;
}): Promise<WebhookVerificationResult> {
  const candidateRows = await db
    .select()
    .from(paymentsGatewaySettingsTable)
    .where(
      and(
        eq(paymentsGatewaySettingsTable.gateway, args.gateway),
        eq(paymentsGatewaySettingsTable.enabled, true),
      ),
    );
  for (const row of candidateRows) {
    if (!row.webhookSecretRef || !row.secretRef || !row.keyIdMasked) continue;
    const webhookSecret = readSecretOptional(row.webhookSecretRef);
    const keySecret = readSecretOptional(row.secretRef);
    if (!webhookSecret || !keySecret) continue;
    const ok = args.adapter.verifyWebhookSignature({
      rawBody: args.rawBody,
      headers: args.headers,
      creds: {
        keyId: row.keyIdMasked,
        keySecret,
        webhookSecret,
        mode: row.mode === "live" ? "live" : "test",
        secretRef: row.secretRef,
      },
    });
    if (ok) {
      return {
        matched: { orgId: row.orgId, branchId: row.branchId },
        candidateCount: candidateRows.length,
      };
    }
  }
  return { matched: null, candidateCount: candidateRows.length };
}

export class PaymentsNotConfiguredError extends Error {
  readonly code = "PAYMENTS_NOT_CONFIGURED";
  constructor(public readonly currency: string) {
    super(
      `No payment gateway is configured for currency ${currency}. ` +
        `Ask an admin to set one up under Administration → Payment Gateways.`,
    );
    this.name = "PaymentsNotConfiguredError";
  }
}

export class RefundExceedsCapturedError extends Error {
  readonly code = "REFUND_EXCEEDS_CAPTURED";
  constructor(public readonly attempted: number, public readonly remaining: number) {
    super(
      `Refund amount ${attempted} exceeds the remaining refundable balance ${remaining} ` +
        `(captured minus already-refunded).`,
    );
    this.name = "RefundExceedsCapturedError";
  }
}

export class InvalidRefundAmountError extends Error {
  readonly code = "INVALID_REFUND_AMOUNT";
  constructor(value: unknown) {
    super(`Refund amount must be a positive integer in minor units. Got: ${String(value)}.`);
    this.name = "InvalidRefundAmountError";
  }
}

export interface CreateIntentInput {
  orgId: number;
  branchId: number | null;
  currency: string;
  amount: number;                     // integer minor units
  linkedEntity?: LinkedEntityRef;
  patientId?: number;
  description?: string;
  metadata?: Record<string, unknown>;
  preferredGateway?: PaymentGateway;
  createdBy?: number;
  patient?: {
    id?: number;
    name?: string;
    email?: string;
    phone?: string;
  };
}

export interface CreateIntentResult {
  intent: PaymentIntent;
  publicKeyId: string;
  checkoutUrl?: string;
  extra?: Record<string, unknown>;
}

/**
 * Resolve the public origin of this server (scheme + host) so we can
 * compose absolute backend URLs (PhonePe webhook callback) without
 * depending on the inbound request — the call may come from a worker.
 *
 * Priority:
 *   1. PUBLIC_BASE_URL — explicit override for production deployments.
 *   2. REPLIT_DOMAINS  — comma-separated list Replit injects for the
 *      deployed app; we take the first entry and assume HTTPS.
 *   3. localhost:PORT  — last-resort dev fallback. PhonePe will reject a
 *      localhost callback in their hosted UI, so this only matters for
 *      unit tests that don't actually reach PhonePe.
 */
function resolvePublicOrigin(): string {
  const explicit = process.env.PUBLIC_BASE_URL?.trim();
  if (explicit) return explicit.replace(/\/$/, "");
  const replitDomains = process.env.REPLIT_DOMAINS?.split(",")[0]?.trim();
  if (replitDomains) return `https://${replitDomains}`;
  const port = process.env.PORT ?? "8080";
  return `http://localhost:${port}`;
}

/**
 * Build the canonical webhook URL the gateway should POST to for
 * server-to-server callbacks. Always points at the API server, never at
 * a frontend route.
 */
function buildBackendWebhookUrl(gateway: string): string {
  return `${resolvePublicOrigin()}/api/payments/webhooks/${gateway}`;
}

/**
 * Append `intent=<id>` to the query string of the well-known *browser-
 * return* URL fields the client may have populated, and inject the
 * gateway-specific server-to-server callback URL where the gateway
 * needs one. Leaves other metadata untouched; non-string / blank
 * values are skipped. Defensive about malformed URLs — if `URL`
 * parsing fails we leave the original string in place rather than
 * throwing (so a typo in metadata doesn't fail the whole order).
 *
 * IMPORTANT: PhonePe's `callbackUrl` is *not* a browser redirect — it's
 * the S2S endpoint where transaction status is delivered. We always
 * override it with the backend webhook URL, regardless of what the
 * client sent (clients should not set it, but we defend in depth).
 * We do NOT stamp the intent id into callbackUrl because the gateway
 * doesn't carry per-intent callback URLs — the same endpoint handles
 * every transaction and resolves the intent from the payload.
 */
const RETURN_URL_KEYS = ["successUrl", "failureUrl", "redirectUrl"] as const;
function stampIntentIdIntoReturnUrls(
  metadata: Record<string, unknown> | undefined,
  intentId: number,
  gateway?: string,
): Record<string, unknown> {
  const base: Record<string, unknown> = { ...(metadata ?? {}), intentId };
  for (const k of RETURN_URL_KEYS) {
    const v = base[k];
    if (typeof v !== "string" || v === "") continue;
    try {
      const u = new URL(v);
      // Only stamp when the URL doesn't already pin an intent id — caller
      // overrides win in case they want a custom redirect to a different
      // intent (e.g. test fixtures pinning a known id).
      if (!u.searchParams.has("intent")) {
        u.searchParams.set("intent", String(intentId));
      }
      base[k] = u.toString();
    } catch {
      // If it's not a parseable absolute URL, just append crudely. PayU and
      // PhonePe both reject relative URLs so a malformed value will still
      // fail at the gateway, but we don't want to throw here.
      const sep = v.includes("?") ? "&" : "?";
      base[k] = `${v}${sep}intent=${intentId}`;
    }
  }
  // PhonePe callbackUrl override — always the canonical S2S webhook,
  // no intent id in the URL (the gateway doesn't echo it; resolution is
  // by merchantTransactionId in the body).
  if (gateway === "phonepe") {
    base.callbackUrl = buildBackendWebhookUrl("phonepe");
  } else {
    // Strip any client-supplied callbackUrl for other gateways too —
    // none of our other adapters use it, and leaving stale values in
    // metadata is confusing in the audit log.
    delete base.callbackUrl;
  }
  return base;
}

/**
 * How long (in minutes) a freshly-created gateway order stays usable before
 * we consider it stale. Once past this window the order has almost certainly
 * expired on the gateway side, so relaunching its checkout would fail with an
 * "expired order" error. We stamp `expiresAt = now + ttl` onto the intent when
 * the gateway order is created, and a background sweep
 * ({@link expireStaleIntents}) flips any still-non-terminal intent past its
 * `expiresAt` to status `expired` so the idempotent-reuse query never hands a
 * dead order back to the client.
 *
 * Defaults are anchored to each gateway's published order TTL (shortest wins):
 *   - razorpay: orders/payment sessions lapse ~15 min after creation.
 *   - phonepe:  hosted pages time out ~20 min.
 *   - payu:     UPI collect / hosted checkout ~30 min.
 *   - stripe:   PaymentIntents live much longer, but 30 min keeps the reuse
 *               window sane (a patient returning a day later should get a
 *               fresh intent, not a 24h-old one).
 *
 * A single global override `PAYMENT_INTENT_EXPIRY_MINUTES` (positive integer)
 * takes precedence over the per-gateway map when set, so operators can tune
 * the window without a code change.
 */
const GATEWAY_ORDER_TTL_MINUTES: Record<string, number> = {
  razorpay: 15,
  phonepe: 20,
  payu: 30,
  stripe: 30,
};
const DEFAULT_INTENT_TTL_MINUTES = 30;

/** Statuses that represent a pre-completion, reusable-then-expirable intent. */
const EXPIRABLE_STATUSES = ["created", "requires_action"] as const;

/**
 * Resolve the TTL (minutes) for a gateway, honouring the global env override.
 */
export function resolveIntentTtlMinutes(gateway: string): number {
  const raw = process.env.PAYMENT_INTENT_EXPIRY_MINUTES;
  if (raw != null && raw.trim() !== "") {
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) return Math.trunc(n);
  }
  return GATEWAY_ORDER_TTL_MINUTES[gateway] ?? DEFAULT_INTENT_TTL_MINUTES;
}

/** Compute the absolute expiry timestamp for an intent on a given gateway. */
function resolveIntentExpiry(gateway: string, from: Date = new Date()): Date {
  return new Date(from.getTime() + resolveIntentTtlMinutes(gateway) * 60 * 1000);
}

/**
 * Mark pre-completion intents whose `expiresAt` has elapsed as `expired`.
 *
 * Run periodically by the payment reconciler. Only touches rows still in a
 * reusable pre-payment state (`created` / `requires_action`) with a non-NULL
 * `expiresAt` in the past — `lt(expiresAt, now)` is NULL-false for rows that
 * never got a stamp, so legacy rows are left alone. `processing` is
 * deliberately excluded: the gateway accepted the auth and capture is
 * pending, so it should settle via webhook/reconcile rather than be expired.
 *
 * Idempotent: re-running after everything is expired updates zero rows.
 */
export async function expireStaleIntents(opts?: { now?: Date }): Promise<{ expired: number }> {
  const now = opts?.now ?? new Date();
  const rows = await db
    .update(paymentIntentsTable)
    .set({
      status: "expired",
      failureReason: "Gateway order expired before completion (auto-expired).",
    })
    .where(
      and(
        inArray(paymentIntentsTable.status, EXPIRABLE_STATUSES as unknown as string[]),
        lt(paymentIntentsTable.expiresAt, now),
      ),
    )
    .returning({ id: paymentIntentsTable.id });
  return { expired: rows.length };
}

/**
 * Create a payment intent + register the order with the gateway. The local
 * row is inserted FIRST (status='created') so we always have an audit
 * landing pad even if the gateway call fails — in that case we mark the row
 * 'failed' with the error in `failureReason` and re-throw.
 */
export async function createIntent(input: CreateIntentInput): Promise<CreateIntentResult> {
  if (!Number.isInteger(input.amount) || input.amount <= 0) {
    throw new Error(`amount must be a positive integer in minor units. Got: ${input.amount}`);
  }
  const resolved = await resolveGateway({
    orgId: input.orgId,
    branchId: input.branchId,
    currency: input.currency,
    preferredGateway: input.preferredGateway,
  });
  if (!resolved) throw new PaymentsNotConfiguredError(input.currency);

  const [intent] = await db
    .insert(paymentIntentsTable)
    .values({
      orgId: input.orgId,
      branchId: input.branchId,
      gateway: resolved.settings.gateway,
      currency: input.currency.toUpperCase(),
      amount: input.amount,
      status: "created",
      linkedEntityType: input.linkedEntity?.type,
      linkedEntityId: input.linkedEntity?.id,
      patientId: input.patientId,
      description: input.description,
      metadata: input.metadata ?? {},
      createdBy: input.createdBy,
    })
    .returning();
  if (!intent) throw new Error("Failed to insert payment intent row.");

  try {
    // Stamp the freshly-minted intent id into any return URLs the caller
    // pre-populated. This is essential for hosted-checkout gateways
    // (PayU's surl/furl, PhonePe's redirectUrl) — the browser is
    // redirected back to those URLs after the gateway flow finishes, and
    // the patient-facing /payments/return/* landing pages need the intent
    // id from the URL so they can poll for the captured/failed status.
    // We do it here (rather than asking the client to template the id)
    // because clients don't know the id until createIntent returns, but
    // the URL must already be inside the order before the adapter call.
    const metadataWithIds = stampIntentIdIntoReturnUrls(
      input.metadata,
      intent.id,
      resolved.settings.gateway,
    );
    const order = await resolved.adapter.createOrder(
      {
        amount: input.amount,
        currency: input.currency,
        intentId: intent.id,
        description: input.description,
        metadata: metadataWithIds,
        patient: input.patient,
      },
      resolved.creds,
    );
    // Task #975 — stash the gateway-side checkout launch data
    // (`publicKeyId`, `checkoutUrl`, `extra`) into the intent's
    // metadata under the reserved `_checkout` key. We need it for
    // the idempotent reuse path: if the patient retries the booking
    // CTA, the route layer hands back the existing in-flight intent
    // instead of opening a second gateway order, and the client still
    // needs these fields to relaunch the SDK / redirect to the hosted
    // page. Stored under a leading-underscore namespace so it can't
    // collide with caller-supplied metadata keys.
    const reuseExtras: Record<string, unknown> = {
      publicKeyId: order.publicKeyId ?? null,
      checkoutUrl: order.checkoutUrl ?? null,
      extra: order.extra ?? null,
    };
    const persistedMeta: Record<string, unknown> = {
      ...metadataWithIds,
      _checkout: reuseExtras,
    };
    const [updated] = await db
      .update(paymentIntentsTable)
      .set({
        gatewayOrderId: order.gatewayOrderId,
        status: "requires_action",
        metadata: persistedMeta,
        // Stamp the gateway-order TTL so the reconciler's expiry sweep
        // (expireStaleIntents) can retire this intent once the gateway-side
        // order has lapsed, and the reuse query stops handing it back.
        expiresAt: resolveIntentExpiry(resolved.settings.gateway),
      })
      .where(eq(paymentIntentsTable.id, intent.id))
      .returning();
    return {
      intent: updated ?? intent,
      publicKeyId: order.publicKeyId,
      checkoutUrl: order.checkoutUrl,
      extra: order.extra,
    };
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    await db
      .update(paymentIntentsTable)
      .set({ status: "failed", failureReason: msg.slice(0, 1000) })
      .where(eq(paymentIntentsTable.id, intent.id));
    throw e;
  }
}

/**
 * Ingest a webhook event. Caller (route handler) MUST have already verified
 * the signature via `adapter.verifyWebhookSignature` and pass the result in,
 * along with the org/branch of the settings row whose secret verified it.
 *
 * Idempotency is enforced via the unique index on (gateway, event_id) — a
 * duplicate insert returns `status: "duplicate"`.
 */
/**
 * Resolve which local payment intent (if any) a parsed webhook event belongs
 * to. Shared by `ingestWebhook` (first delivery) and `replayWebhookEvent`
 * (admin-initiated re-processing) so both use identical tenant-scoping rules.
 *
 * We scope the lookup by `orgId` so a spoofed event from one tenant cannot
 * land on another tenant's intent. When we DO find an intent, we report
 * *its* org/branch — not the verifying settings row's — because an org-wide
 * gateway config has branch_id NULL while the intent it points at may belong
 * to a specific branch. Without this, branch-scoped admins would never see
 * their own webhook events.
 */
async function findIntentForEvent(
  gateway: PaymentGateway,
  event: ParsedWebhookEvent,
  orgId: number | null,
): Promise<{ intentId?: number; intentOrgId: number | null; intentBranchId: number | null }> {
  let intentId: number | undefined;
  let intentOrgId: number | null = null;
  let intentBranchId: number | null = null;
  if (event.gatewayOrderId) {
    const conds = [
      eq(paymentIntentsTable.gateway, gateway),
      eq(paymentIntentsTable.gatewayOrderId, event.gatewayOrderId),
    ];
    if (orgId != null) conds.push(eq(paymentIntentsTable.orgId, orgId));
    const [intent] = await db
      .select({
        id: paymentIntentsTable.id,
        orgId: paymentIntentsTable.orgId,
        branchId: paymentIntentsTable.branchId,
      })
      .from(paymentIntentsTable)
      .where(and(...conds));
    if (intent) {
      intentId = intent.id;
      intentOrgId = intent.orgId;
      intentBranchId = intent.branchId;
    }
  }
  // Refund webhooks usually carry a refund id but not the parent order id.
  // Walk the existing refund row → its intent so refund.* events can also
  // be attributed correctly to a branch.
  if (intentId == null && event.gatewayRefundId) {
    const refundConds = [
      eq(paymentRefundsTable.gateway, gateway),
      eq(paymentRefundsTable.gatewayRefundId, event.gatewayRefundId),
    ];
    const [hit] = await db
      .select({
        intentId: paymentRefundsTable.intentId,
        orgId: paymentRefundsTable.orgId,
        branchId: paymentRefundsTable.branchId,
      })
      .from(paymentRefundsTable)
      .where(and(...refundConds));
    if (hit && (orgId == null || hit.orgId === orgId)) {
      intentId = hit.intentId;
      intentOrgId = hit.orgId;
      intentBranchId = hit.branchId;
    }
  }
  return { intentId, intentOrgId, intentBranchId };
}

export async function ingestWebhook(args: {
  gateway: PaymentGateway;
  adapter: GatewayAdapter;
  signatureVerified: boolean;
  rawJson: unknown;
  orgId: number | null;
  branchId: number | null;
  /**
   * Exact request bytes the signature was computed over. Persisted (base64)
   * so an admin replay can re-run the same HMAC check instead of trusting the
   * stored payload blindly. Optional only for legacy/synthetic callers.
   */
  rawBody?: Buffer;
  /** Request headers an adapter reads during verification (e.g. signatures). */
  headers?: WebhookHeaders;
}): Promise<{ status: "stored" | "duplicate" | "ignored"; intentId?: number }> {
  const event = args.adapter.parseWebhookEvent(args.rawJson);

  // Try to link this event to an existing intent.
  const { intentId, intentOrgId, intentBranchId } = await findIntentForEvent(
    args.gateway,
    event,
    args.orgId,
  );

  // Effective tenant attribution: prefer the matched intent's tenant, fall
  // back to the verifying settings row's tenant when the event refers to no
  // local intent (e.g. test events from the gateway dashboard).
  const effectiveOrgId = intentOrgId ?? args.orgId;
  const effectiveBranchId = intentId != null ? intentBranchId : args.branchId;

  try {
    await db.insert(paymentWebhookEventsTable).values({
      gateway: args.gateway,
      eventId: event.eventId,
      eventType: event.eventType,
      signatureVerified: args.signatureVerified,
      orgId: effectiveOrgId,
      branchId: effectiveBranchId,
      intentId,
      payload: event.raw,
      rawBody: args.rawBody ? args.rawBody.toString("base64") : null,
      signatureHeaders: args.headers ? normalizeWebhookHeaders(args.headers) : null,
      processingStatus: "received",
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.includes("payment_webhook_events_uniq_gateway_event")) {
      return { status: "duplicate", intentId };
    }
    throw e;
  }

  if (!args.signatureVerified) {
    await markWebhookProcessed(args.gateway, event.eventId, "failed", "Signature did not verify");
    return { status: "stored", intentId };
  }

  if (intentId != null) {
    await applyWebhookToIntent(intentId, args.gateway, event);
    await markWebhookProcessed(args.gateway, event.eventId, "processed");
  } else {
    await markWebhookProcessed(args.gateway, event.eventId, "ignored", "No matching intent");
  }
  return { status: "stored", intentId };
}

export class WebhookEventNotFoundError extends Error {
  readonly code = "WEBHOOK_EVENT_NOT_FOUND";
  constructor(public readonly eventRowId: number) {
    super(`Webhook event #${eventRowId} not found in this organization.`);
    this.name = "WebhookEventNotFoundError";
  }
}

/**
 * Raised when a replay cannot re-establish the webhook's authenticity, so we
 * refuse to mutate any payment state. Two causes:
 *   - the row predates raw-payload capture (no bytes/headers to re-verify), or
 *   - the stored signature no longer matches any configured webhook secret
 *     (e.g. the secret was rotated).
 * Either way the replay fails closed — it never bypasses verification.
 */
export class WebhookReplayUnverifiableError extends Error {
  readonly code = "WEBHOOK_REPLAY_UNVERIFIABLE";
  constructor(
    public readonly eventRowId: number,
    public readonly reason: "no_verification_inputs" | "signature_mismatch",
    message: string,
  ) {
    super(message);
    this.name = "WebhookReplayUnverifiableError";
  }
}

export interface ReplayWebhookResult {
  status: "processed" | "ignored" | "failed";
  intentId?: number;
  /** processing_status the row had immediately before this replay. */
  previousStatus: string;
  /** processing_status the row holds after the replay. */
  processingStatus: string;
  processingError: string | null;
  processedAt: Date | null;
  branchId: number | null;
  gateway: PaymentGateway;
  eventId: string;
  eventType: string;
}

/**
 * Replay a previously-received webhook event by re-entering the SAME
 * verify-then-ingest path the live receiver uses — never a trusted shortcut.
 *
 * Operators reach for this when a webhook landed but got stuck — usually
 * "No matching intent" because of a multi-branch routing miss or because the
 * intent was created after the event arrived. After fixing the underlying
 * config, replaying re-runs intent linking and the state transition.
 *
 * Trust model: the stored raw bytes + headers are re-run through
 * {@link verifyWebhookAgainstSettings}, exactly as on first delivery. If the
 * row has no captured verification inputs (legacy) or the signature no longer
 * matches any configured secret, we throw {@link WebhookReplayUnverifiableError}
 * and mutate nothing. A replay therefore cannot force-process an unverifiable
 * payload.
 *
 * Idempotency: this never inserts a new row. It re-processes the **same**
 * `(gateway, event_id)` row, matching the unique-index contract enforced on
 * first delivery.
 */
export async function replayWebhookEvent(args: {
  eventRowId: number;
  orgId: number;
}): Promise<ReplayWebhookResult> {
  const [row] = await db
    .select()
    .from(paymentWebhookEventsTable)
    .where(
      and(
        eq(paymentWebhookEventsTable.id, args.eventRowId),
        eq(paymentWebhookEventsTable.orgId, args.orgId),
      ),
    );
  if (!row) throw new WebhookEventNotFoundError(args.eventRowId);

  const gateway = row.gateway as PaymentGateway;
  const { getAdapter } = await import("./gateway-router");
  const adapter = getAdapter(gateway);
  if (!adapter) {
    throw new Error(
      `Gateway "${gateway}" is not implemented; cannot replay webhook event #${args.eventRowId}.`,
    );
  }

  // Fail closed if we can't re-establish authenticity. Rows captured before
  // raw-payload storage have nothing to verify against.
  if (!row.rawBody || !row.signatureHeaders) {
    throw new WebhookReplayUnverifiableError(
      args.eventRowId,
      "no_verification_inputs",
      `Webhook event #${args.eventRowId} predates raw-payload capture, so its ` +
        `signature can no longer be verified. It cannot be safely replayed.`,
    );
  }

  // Re-run the EXACT signature check the live receiver does, over the stored
  // raw bytes. A rotated/removed secret means no match → refuse to process.
  const { matched: verified } = await verifyWebhookAgainstSettings({
    gateway,
    adapter,
    rawBody: Buffer.from(row.rawBody, "base64"),
    headers: row.signatureHeaders as WebhookHeaders,
  });
  if (!verified) {
    throw new WebhookReplayUnverifiableError(
      args.eventRowId,
      "signature_mismatch",
      `The stored signature for webhook event #${args.eventRowId} no longer ` +
        `verifies against any configured webhook secret (it may have been ` +
        `rotated). Replay refused.`,
    );
  }

  const previousStatus = row.processingStatus;
  const event = adapter.parseWebhookEvent(row.payload);

  // Re-attempt intent linking. The whole point of a replay is that a
  // previously-unmatched event can now resolve once the admin has fixed the
  // routing/config.
  const { intentId, intentOrgId, intentBranchId } = await findIntentForEvent(
    gateway,
    event,
    args.orgId,
  );

  // Keep the existing row's attribution accurate when we newly resolve an
  // intent — rather than spawning a duplicate row.
  const effectiveBranchId = intentId != null ? intentBranchId : row.branchId;
  if (
    intentId != null &&
    (row.intentId !== intentId || row.branchId !== effectiveBranchId)
  ) {
    await db
      .update(paymentWebhookEventsTable)
      .set({ intentId, branchId: effectiveBranchId, orgId: intentOrgId ?? row.orgId })
      .where(eq(paymentWebhookEventsTable.id, row.id));
  }

  if (intentId != null) {
    await applyWebhookToIntent(intentId, gateway, event);
    await markWebhookProcessed(gateway, event.eventId, "processed");
  } else {
    await markWebhookProcessed(gateway, event.eventId, "ignored", "No matching intent");
  }

  // Re-read so the caller (and inline UI) sees the canonical post-replay row.
  const [updated] = await db
    .select()
    .from(paymentWebhookEventsTable)
    .where(eq(paymentWebhookEventsTable.id, row.id));

  return {
    status: (updated?.processingStatus ?? "ignored") as ReplayWebhookResult["status"],
    intentId,
    previousStatus,
    processingStatus: updated?.processingStatus ?? "ignored",
    processingError: updated?.processingError ?? null,
    processedAt: updated?.processedAt ?? null,
    branchId: effectiveBranchId,
    gateway,
    eventId: event.eventId,
    eventType: event.eventType,
  };
}

async function markWebhookProcessed(
  gateway: PaymentGateway,
  eventId: string,
  status: "processed" | "failed" | "ignored",
  err?: string,
) {
  await db
    .update(paymentWebhookEventsTable)
    .set({
      processingStatus: status,
      processingError: err,
      processedAt: new Date(),
    })
    .where(
      and(
        eq(paymentWebhookEventsTable.gateway, gateway),
        eq(paymentWebhookEventsTable.eventId, eventId),
      ),
    );
}

async function applyWebhookToIntent(intentId: number, gateway: PaymentGateway, event: ParsedWebhookEvent) {
  const [intent] = await db.select().from(paymentIntentsTable).where(eq(paymentIntentsTable.id, intentId));
  if (!intent) return;

  // payment.captured / payment.authorized → record a transaction
  if (event.gatewayTxnId && (event.eventType.endsWith(".captured") || event.eventType.endsWith(".authorized"))) {
    try {
      await db.insert(paymentTransactionsTable).values({
        intentId,
        orgId: intent.orgId,
        branchId: intent.branchId,
        gateway,
        gatewayTxnId: event.gatewayTxnId,
        amount: event.amount ?? intent.amount,
        currency: event.currency ?? intent.currency,
        status: event.eventType.endsWith(".captured") ? "captured" : "authorized",
        method: event.method,
        rawPayload: event.raw,
      });
    } catch (e: unknown) {
      // Duplicate gateway_txn_id is fine — we've seen this txn before.
      const msg = e instanceof Error ? e.message : String(e);
      if (!msg.includes("payment_txns_uniq_gateway_txn")) throw e;
    }
  }

  if (event.eventType.endsWith(".captured")) {
    // Persist the gateway-assigned payment id under both a gateway-specific
    // key and a generic alias. Adapters that issue refunds need to look it up
    // (Razorpay → razorpayPaymentId, PayU → mihpayid, PhonePe → falls back to
    // gatewayOrderId on the intent itself), so writing all of them keeps each
    // adapter self-contained without a switch on `gateway` here. The generic
    // `gatewayPaymentId` is a future-proof fallback for any new adapter.
    const baseMeta = (intent.metadata ?? {}) as Record<string, unknown>;
    const gatewayMeta: Record<string, unknown> = {
      gatewayPaymentId: event.gatewayTxnId,
    };
    if (gateway === "razorpay") {
      gatewayMeta.razorpayPaymentId = event.gatewayTxnId;
    } else if (gateway === "stripe") {
      gatewayMeta.stripePaymentIntentId = event.gatewayTxnId;
    } else if (gateway === "payu") {
      gatewayMeta.payuMihpayid = event.gatewayTxnId;
      gatewayMeta.mihpayid = event.gatewayTxnId; // legacy alias the adapter accepts
    } else if (gateway === "phonepe") {
      gatewayMeta.phonepeTransactionId = event.gatewayTxnId;
    }
    const newMeta = { ...baseMeta, ...gatewayMeta };
    await db
      .update(paymentIntentsTable)
      .set({ status: "succeeded", capturedAt: new Date(), metadata: newMeta })
      .where(eq(paymentIntentsTable.id, intentId));
    // VC subscription activation hook (Task #961). Webhook captures for
    // vc_subscription-linked intents flip the draft sub → active so the
    // patient can immediately redeem visits. Best-effort — a failure
    // here MUST NOT roll back the captured payment.
    if (intent.linkedEntityType === "vc_subscription" && intent.linkedEntityId != null) {
      try {
        const { activateSubscription } = await import("../vc/subscriptions");
        await activateSubscription(intent.linkedEntityId, {
          paymentRef: `intent:${intentId}`,
        });
      } catch (e) {
        // eslint-disable-next-line no-console
        console.error("[Payments] vc_subscription activation hook failed:", e);
      }
    }
    if (intent.linkedEntityType === "ipd_advance" && intent.linkedEntityId != null) {
      try {
        const { blockBedOnPayment } = await import("../ipd/bed-blocking");
        const meta = (intent.metadata ?? {}) as Record<string, unknown>;
        const bedBlockingRequestId =
          typeof meta.bedBlockingRequestId === "number"
            ? meta.bedBlockingRequestId
            : intent.linkedEntityId;
        await blockBedOnPayment({
          bedBlockingRequestId,
          amountMajor: intent.amount / 100,
          paymentMode: "online",
          paymentReference: `intent:${intentId}`,
          orgId: intent.orgId,
          branchId: intent.branchId,
          cashierId: intent.createdBy,
          patientId: intent.patientId,
          // Online/webhook capture: no staff is at the desk, so push a
          // realtime `bed_blocked` event to the ward/branch (task-1014).
          notifyStaffRealtime: true,
        });
      } catch (e) {
        // eslint-disable-next-line no-console
        console.error("[Payments] ipd_advance bed-blocking hook failed:", e);
      }
    }
    if (intent.linkedEntityType === "ipd_topup" && intent.linkedEntityId != null) {
      try {
        const { recordTopupOnPayment } = await import("../ipd/bed-blocking");
        const meta = (intent.metadata ?? {}) as Record<string, unknown>;
        const admissionId =
          typeof meta.admissionId === "number"
            ? meta.admissionId
            : intent.linkedEntityId;
        await recordTopupOnPayment({
          admissionId,
          patientId: intent.patientId ?? 0,
          amountMajor: intent.amount / 100,
          paymentMode: "online",
          paymentReference: `intent:${intentId}`,
          orgId: intent.orgId,
          branchId: intent.branchId,
          cashierId: intent.createdBy,
        });
      } catch (e) {
        // eslint-disable-next-line no-console
        console.error("[Payments] ipd_topup deposit hook failed:", e);
      }
    }
    if (intent.linkedEntityType === "vc_appointment" && intent.linkedEntityId != null) {
      try {
        const { markAppointmentPaid } = await import("../vc/appointments");
        await markAppointmentPaid(
          intent.orgId,
          intent.linkedEntityId,
          `intent:${intentId}`,
        );
      } catch (e) {
        // eslint-disable-next-line no-console
        console.error("[Payments] vc_appointment paid hook failed:", e);
      }
    }
    // Task #923 — notify the patient that their stuck payment succeeded,
    // but only when this is a reconciler-originated transition (the patient
    // likely closed the browser). Real webhooks during an active checkout
    // are visible in the PaymentReturn polling UI and don't need a push.
    // Best-effort: a failure here MUST NOT roll back the captured payment.
    const isReconciled = (event.raw as Record<string, unknown> | null)?.reconciled === true;
    if (isReconciled) {
      try {
        const { notifyPatientOfReconciledPayment } = await import("./payment-notification");
        await notifyPatientOfReconciledPayment(
          { ...intent, status: "succeeded" },
          "succeeded",
        );
      } catch (e) {
        // eslint-disable-next-line no-console
        console.error("[Payments] patient payment notification (succeeded) failed:", e);
      }
    }
  } else if (event.eventType.endsWith(".failed")) {
    await db
      .update(paymentIntentsTable)
      .set({ status: "failed", failureReason: event.failureReason ?? "Gateway reported failure" })
      .where(eq(paymentIntentsTable.id, intentId));
    // Task #975 — release the slot so another patient can grab it.
    // Only fires on the *.failed terminal webhook so a `requires_action`
    // intent that succeeds on retry isn't prematurely released.
    if (intent.linkedEntityType === "vc_appointment" && intent.linkedEntityId != null) {
      try {
        const { releaseAppointmentForFailedPayment } = await import("../vc/appointments");
        await releaseAppointmentForFailedPayment(
          intent.orgId,
          intent.linkedEntityId,
          event.failureReason ?? "payment_failed",
        );
      } catch (e) {
        // eslint-disable-next-line no-console
        console.error("[Payments] vc_appointment release hook failed:", e);
      }
    }
    // Task #923 — notify the patient that their stuck payment failed,
    // but only when this is a reconciler-originated transition. Real
    // webhook failures are visible to the patient on the return page.
    // Best-effort: a failure here MUST NOT break webhook processing.
    const isReconciledFail = (event.raw as Record<string, unknown> | null)?.reconciled === true;
    if (isReconciledFail) {
      try {
        const { notifyPatientOfReconciledPayment } = await import("./payment-notification");
        await notifyPatientOfReconciledPayment(
          { ...intent, status: "failed", failureReason: event.failureReason ?? "Gateway reported failure" },
          "failed",
        );
      } catch (e) {
        // eslint-disable-next-line no-console
        console.error("[Payments] patient payment notification (failed) failed:", e);
      }
    }
  } else if (event.eventType.startsWith("refund.") && event.gatewayRefundId) {
    // Map the webhook event type to the row-level terminal status. The
    // gateway sends `refund.processed` when funds settled back to the
    // customer and `refund.failed` when the issuer/network rejected the
    // refund. `refund.created` is informational (refund accepted but not
    // yet settled) and we keep the existing pre-issued row in `processing`.
    const newStatus = event.eventType.endsWith(".processed")
      ? "succeeded"
      : event.eventType.endsWith(".failed")
        ? "failed"
        : "processing";

    // Upsert by (gateway, gatewayRefundId). If `issueRefund` already created
    // a row in Phase 2, we MUST update its status here rather than silently
    // swallowing a unique-violation — otherwise the row stays in 'requested'
    // forever and the SUM(succeeded) check below excludes it, leaving the
    // intent permanently `partially_refunded` or holding reserved capacity
    // that should have been released.
    const [existingRefund] = await db
      .select({ id: paymentRefundsTable.id, status: paymentRefundsTable.status })
      .from(paymentRefundsTable)
      .where(
        and(
          eq(paymentRefundsTable.gateway, gateway),
          eq(paymentRefundsTable.gatewayRefundId, event.gatewayRefundId),
        ),
      );

    if (existingRefund) {
      // Don't downgrade a terminal row from succeeded/failed back to
      // processing if a stale/duplicate webhook arrives out of order.
      const isTerminal = existingRefund.status === "succeeded" || existingRefund.status === "failed";
      if (!isTerminal || newStatus === existingRefund.status) {
        await db
          .update(paymentRefundsTable)
          .set({
            status: newStatus,
            rawPayload: event.raw,
            ...(event.amount != null ? { amount: event.amount } : {}),
            ...(event.currency ? { currency: event.currency } : {}),
          })
          .where(eq(paymentRefundsTable.id, existingRefund.id));
      }
    } else {
      // Refund originated outside our system (e.g. issued from the gateway
      // dashboard). Create a fresh row so it shows up in our ledger.
      try {
        await db.insert(paymentRefundsTable).values({
          intentId,
          orgId: intent.orgId,
          branchId: intent.branchId,
          gateway,
          gatewayRefundId: event.gatewayRefundId,
          amount: event.amount ?? 0,
          currency: event.currency ?? intent.currency,
          status: newStatus,
          rawPayload: event.raw,
        });
      } catch (e: unknown) {
        // Concurrent webhook race: another delivery just inserted the row.
        // The next webhook delivery (gateways always retry) will land in
        // the existingRefund branch above and update correctly.
        const msg = e instanceof Error ? e.message : String(e);
        if (!msg.includes("payment_refunds_uniq_gateway_refund")) throw e;
      }
    }

    // Recompute the intent's overall status based on succeeded refunds.
    // `refund.processed` typically advances the intent; `refund.failed`
    // doesn't, but is harmless to recompute (failed rows are excluded).
    if (event.eventType === "refund.processed" || event.eventType === "refund.failed") {
      const [agg] = await db
        .select({ total: sql<string>`COALESCE(SUM(${paymentRefundsTable.amount}), 0)` })
        .from(paymentRefundsTable)
        .where(and(eq(paymentRefundsTable.intentId, intentId), eq(paymentRefundsTable.status, "succeeded")));
      const refunded = Number(agg?.total ?? 0);
      const captured = Number(intent.amount);
      // Only move the intent forward (succeeded → partially_refunded → refunded).
      // A `refund.failed` event must not flip a previously-fully-refunded
      // intent back to partially_refunded.
      let nextStatus = intent.status;
      if (refunded >= captured && captured > 0) {
        nextStatus = "refunded";
      } else if (refunded > 0 && intent.status !== "refunded") {
        nextStatus = "partially_refunded";
      }
      if (nextStatus !== intent.status) {
        await db.update(paymentIntentsTable).set({ status: nextStatus }).where(eq(paymentIntentsTable.id, intentId));
      }
    }
  }
}

/**
 * Issue a refund. Race-safe via a two-phase commit pattern:
 *
 *   PHASE 1 (DB transaction, holds row lock):
 *     - SELECT ... FOR UPDATE on the intent row → serializes concurrent refunds
 *       for the same intent.
 *     - If `idempotencyKey` provided, look up an existing refund with that
 *       key; if found, return it short-circuit (no gateway call).
 *     - SUM(non-failed refunds) inside the transaction → race-safe bound.
 *     - INSERT a "requested" refund row carrying the idempotency key. The
 *       partial unique index `payment_refunds_uniq_intent_idempotency`
 *       guarantees that two concurrent same-key requests cannot both
 *       reserve capacity.
 *     - COMMIT.
 *
 *   PHASE 2 (no DB lock, slow HTTP call to gateway):
 *     - Call the gateway adapter.
 *     - On success: UPDATE the refund row with gatewayRefundId + new status.
 *     - On failure: UPDATE the refund row to 'failed' with the error.
 *
 * This eliminates the classic check-then-act race that allowed two concurrent
 * requests (with the same idempotency key, or none) to both pass pre-checks
 * and both issue gateway refunds.
 */
export async function issueRefund(args: {
  intentId: number;
  amount?: number;
  reason?: string;
  createdBy?: number;
  idempotencyKey?: string;
}): Promise<{ refundId: number; gatewayRefundId: string; status: string; idempotent?: boolean }> {
  // ----- Phase 1: reserve capacity inside a transaction -------------------
  type Reservation =
    | { kind: "existing"; refund: { id: number; gatewayRefundId: string | null; status: string } }
    | { kind: "new"; refundId: number; intent: typeof paymentIntentsTable.$inferSelect; requested: number };

  const reservation: Reservation = await db.transaction(async (tx) => {
    // Lock the intent row for the duration of this txn. Other concurrent
    // refund requests targeting the same intent will queue on this row lock,
    // so the SUM check below is observed atomically with our INSERT.
    // We use Drizzle's typed `.for('update')` so the returned row keeps
    // camelCase field names — raw `tx.execute(SELECT *)` would give us
    // snake_case + a node-postgres QueryResult wrapper.
    const [intent] = await tx
      .select()
      .from(paymentIntentsTable)
      .where(eq(paymentIntentsTable.id, args.intentId))
      .for("update");
    if (!intent) throw new Error("Intent not found");
    if (intent.status !== "succeeded" && intent.status !== "partially_refunded") {
      throw new Error(`Cannot refund an intent in status '${intent.status}'.`);
    }

    // Idempotency short-circuit (inside txn so it sees rows committed by
    // any concurrent transaction that finished while we waited for the lock).
    if (args.idempotencyKey) {
      const [existing] = await tx
        .select()
        .from(paymentRefundsTable)
        .where(
          and(
            eq(paymentRefundsTable.intentId, args.intentId),
            eq(paymentRefundsTable.idempotencyKey, args.idempotencyKey),
          ),
        );
      if (existing) {
        return {
          kind: "existing",
          refund: {
            id: existing.id,
            gatewayRefundId: existing.gatewayRefundId,
            status: existing.status,
          },
        };
      }
    }

    const captured = Number(intent.amount);
    const requested = args.amount != null ? Number(args.amount) : captured;
    if (!Number.isInteger(requested) || requested <= 0) {
      throw new InvalidRefundAmountError(args.amount);
    }

    // SUM check inside the txn — held intent lock blocks competing inserters.
    // 'requested' status is included because we're about to insert one such
    // row ourselves; counting it prevents successive iterations of this same
    // call from over-refunding.
    const [agg] = await tx
      .select({ total: sql<string>`COALESCE(SUM(${paymentRefundsTable.amount}), 0)` })
      .from(paymentRefundsTable)
      .where(
        and(eq(paymentRefundsTable.intentId, args.intentId), sql`${paymentRefundsTable.status} <> 'failed'`),
      );
    const alreadyReserved = Number(agg?.total ?? 0);
    const remaining = captured - alreadyReserved;
    if (requested > remaining) {
      throw new RefundExceedsCapturedError(requested, remaining);
    }

    // Reserve capacity by inserting a 'requested' row. If two concurrent
    // calls share an idempotency key and both reach this insert, the second
    // one violates `payment_refunds_uniq_intent_idempotency` — caught below.
    try {
      const [row] = await tx
        .insert(paymentRefundsTable)
        .values({
          intentId: intent.id,
          orgId: intent.orgId,
          branchId: intent.branchId,
          gateway: intent.gateway,
          idempotencyKey: args.idempotencyKey ?? null,
          amount: requested,
          currency: intent.currency,
          reason: args.reason,
          status: "requested",
          createdBy: args.createdBy,
        })
        .returning({ id: paymentRefundsTable.id });
      if (!row) throw new Error("Failed to reserve refund row.");
      return { kind: "new", refundId: row.id, intent, requested };
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      if (args.idempotencyKey && msg.includes("payment_refunds_uniq_intent_idempotency")) {
        const [existing] = await tx
          .select()
          .from(paymentRefundsTable)
          .where(
            and(
              eq(paymentRefundsTable.intentId, args.intentId),
              eq(paymentRefundsTable.idempotencyKey, args.idempotencyKey),
            ),
          );
        if (existing) {
          return {
            kind: "existing",
            refund: {
              id: existing.id,
              gatewayRefundId: existing.gatewayRefundId,
              status: existing.status,
            },
          };
        }
      }
      throw e;
    }
  });

  if (reservation.kind === "existing") {
    return {
      refundId: reservation.refund.id,
      gatewayRefundId: reservation.refund.gatewayRefundId ?? "",
      status: reservation.refund.status,
      idempotent: true,
    };
  }

  // ----- Phase 2: call the gateway (no DB lock held) -----------------------
  const { intent, requested, refundId } = reservation;
  const resolved = await resolveGateway({
    orgId: intent.orgId,
    branchId: intent.branchId,
    currency: intent.currency,
    preferredGateway: intent.gateway as PaymentGateway,
  });
  if (!resolved) {
    await db
      .update(paymentRefundsTable)
      .set({ status: "failed", reason: "Gateway not configured at refund time." })
      .where(eq(paymentRefundsTable.id, refundId));
    throw new PaymentsNotConfiguredError(intent.currency);
  }

  try {
    const gatewayResult = await resolved.adapter.refund(
      { intent, amount: requested, reason: args.reason },
      resolved.creds,
    );
    const [updated] = await db
      .update(paymentRefundsTable)
      .set({
        gatewayRefundId: gatewayResult.gatewayRefundId,
        status: gatewayResult.status,
        rawPayload: gatewayResult.raw,
      })
      .where(eq(paymentRefundsTable.id, refundId))
      .returning();
    return {
      refundId,
      gatewayRefundId: updated?.gatewayRefundId ?? gatewayResult.gatewayRefundId,
      status: updated?.status ?? gatewayResult.status,
    };
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    await db
      .update(paymentRefundsTable)
      .set({ status: "failed", reason: msg.slice(0, 1000) })
      .where(eq(paymentRefundsTable.id, refundId));
    throw e;
  }
}

/**
 * Used by the admin "Verify" button to ping the gateway with the configured
 * credentials and persist the result for display.
 */
export async function verifyGatewayCredentials(args: {
  gateway: PaymentGateway;
  creds: GatewayCredentials;
}): Promise<{ ok: boolean; details?: string }> {
  const adapter = (await import("./gateway-router")).getAdapter(args.gateway);
  if (!adapter) return { ok: false, details: `Gateway "${args.gateway}" is not implemented yet.` };
  return adapter.verifyCredentials(args.creds);
}

/**
 * Statuses that don't need (and shouldn't be touched by) reconcile —
 * the gateway has already given a terminal answer or the refund pipeline
 * is in charge of the row.
 */
const NON_RECONCILABLE_STATUSES: ReadonlySet<string> = new Set([
  "succeeded",
  "captured",
  "failed",
  "cancelled",
  "expired",
  "refunded",
  "partially_refunded",
]);

export interface ReconcileIntentResult {
  /** The intent row after any reconcile-driven update. */
  intent: PaymentIntent;
  /** Outcome of the gateway query: did it actually move us forward? */
  outcome: "succeeded" | "failed" | "pending" | "unknown" | "already_terminal" | "unsupported";
  /**
   * Human-readable message for the UI, e.g. "Still pending at the gateway"
   * or "Gateway reports the payment failed: <reason>".
   */
  message: string;
}

/**
 * Ask the gateway out-of-band what the current state of `intentId` is,
 * and apply any terminal answer to the local intent row. Used by the
 * patient-facing landing page when polling hits its deadline, and by
 * the periodic reconciler for stuck intents older than ~10 minutes.
 *
 * Safety properties:
 *   - Already-terminal intents short-circuit (no gateway call). This makes
 *     the endpoint cheap to call repeatedly from the UI's "Check again"
 *     button.
 *   - Adapters that don't implement reconcileOrder return `unsupported`
 *     rather than mutating anything.
 *   - On a pending/unknown response we leave the row untouched; it stays
 *     in `requires_action` so the next reconcile attempt picks it up.
 *   - On succeeded/failed we synthesise a ParsedWebhookEvent and feed it
 *     through `applyWebhookToIntent` so the same idempotent capture-row
 *     insert + intent state transition runs that a real webhook would.
 */
export async function reconcileIntent(args: {
  intentId: number;
  orgId?: number;
}): Promise<ReconcileIntentResult> {
  const conds = [eq(paymentIntentsTable.id, args.intentId)];
  if (args.orgId != null) conds.push(eq(paymentIntentsTable.orgId, args.orgId));
  const [intent] = await db.select().from(paymentIntentsTable).where(and(...conds));
  if (!intent) {
    throw new Error(`Intent ${args.intentId} not found`);
  }

  if (NON_RECONCILABLE_STATUSES.has(intent.status)) {
    return {
      intent,
      outcome: "already_terminal",
      message: `Intent already ${intent.status}; no reconcile needed.`,
    };
  }

  const resolved = await resolveGateway({
    orgId: intent.orgId,
    branchId: intent.branchId,
    currency: intent.currency,
    preferredGateway: intent.gateway as PaymentGateway,
  });
  if (!resolved) {
    return {
      intent,
      outcome: "unsupported",
      message:
        `No payment gateway is currently configured for ${intent.currency} — ` +
        `cannot reconcile intent ${intent.id}. Ask an admin to re-enable the gateway.`,
    };
  }
  if (typeof resolved.adapter.reconcileOrder !== "function") {
    return {
      intent,
      outcome: "unsupported",
      message: `Gateway "${resolved.adapter.gateway}" does not support reconcile.`,
    };
  }

  const result = await resolved.adapter.reconcileOrder({ intent }, resolved.creds);
  if (result.status === "pending") {
    return {
      intent,
      outcome: "pending",
      message: "Gateway still reports this payment as pending — try again in a moment.",
    };
  }
  if (result.status === "unknown") {
    return {
      intent,
      outcome: "unknown",
      message: "Gateway has no record of this payment yet — try again later.",
    };
  }

  // Terminal answer (succeeded or failed). Synthesise a ParsedWebhookEvent
  // and run it through the same applyWebhookToIntent that real webhooks use,
  // so the transaction-row insert + capturedAt + metadata stamping all stay
  // consistent. The synthetic eventId is namespaced with `_reconcile_` so a
  // genuine webhook with its own event id can still arrive afterwards
  // without colliding (the unique index is (gateway, event_id)).
  const gateway = intent.gateway as PaymentGateway;
  const eventType = result.status === "succeeded" ? "payment.captured" : "payment.failed";
  const event: ParsedWebhookEvent = {
    eventId: `${gateway}_reconcile_${intent.id}_${result.status}_${result.gatewayTxnId ?? "no_txn"}`,
    eventType,
    raw: {
      reconciled: true,
      reconciledAt: new Date().toISOString(),
      ...result.raw,
    } as Record<string, unknown>,
  };
  if (intent.gatewayOrderId) event.gatewayOrderId = intent.gatewayOrderId;
  if (result.gatewayTxnId) event.gatewayTxnId = result.gatewayTxnId;
  if (result.amount != null) event.amount = result.amount;
  if (result.currency) event.currency = result.currency;
  if (result.method) event.method = result.method;
  if (result.failureReason) event.failureReason = result.failureReason;

  await applyWebhookToIntent(intent.id, gateway, event);

  // Audit trail of the reconcile attempt itself. Insert into the webhook
  // events table so it shows up in the admin's "Webhook events" view next
  // to real callbacks — same eventId namespace, signatureVerified=true
  // (we just authenticated via the gateway's status API directly).
  try {
    await db.insert(paymentWebhookEventsTable).values({
      gateway,
      eventId: event.eventId,
      eventType,
      signatureVerified: true,
      orgId: intent.orgId,
      branchId: intent.branchId,
      intentId: intent.id,
      payload: event.raw,
      processingStatus: "processed",
      processedAt: new Date(),
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    // A duplicate from a back-to-back reconcile is harmless — the row
    // already records the same outcome.
    if (!msg.includes("payment_webhook_events_uniq_gateway_event")) throw e;
  }

  const [updated] = await db.select().from(paymentIntentsTable).where(eq(paymentIntentsTable.id, intent.id));
  const outIntent = updated ?? intent;
  return {
    intent: outIntent,
    outcome: result.status,
    message:
      result.status === "succeeded"
        ? "Gateway confirmed the payment was captured."
        : `Gateway reported the payment failed${result.failureReason ? `: ${result.failureReason}` : "."}`,
  };
}

/**
 * Internal helpers exposed for unit tests only. Do not import from
 * application code — the public API is `createIntent` etc.
 */
export const __testing = {
  stampIntentIdIntoReturnUrls,
  resolvePublicOrigin,
  buildBackendWebhookUrl,
};
