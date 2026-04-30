/**
 * Payments REST surface.
 *
 * Two clearly-separated route groups:
 *   1. Admin / settings: list, upsert, verify gateway configurations. Always
 *      JSON, always RBAC-protected. The `secret_ref` and `webhook_secret_ref`
 *      values name env vars — never the secrets themselves.
 *   2. Runtime: create intents, look up status, refund, and receive webhooks.
 *      Webhook route is *unauthenticated* and verifies the gateway-supplied
 *      HMAC signature against the raw request bytes captured by the
 *      `express.json({ verify })` hook in `app.ts`.
 */

import { Router, type IRouter } from "express";
import { and, asc, eq, sql } from "drizzle-orm";
import {
  db,
  paymentIntentsTable,
  paymentRefundsTable,
  paymentTransactionsTable,
  paymentsGatewaySettingsTable,
  paymentWebhookEventsTable,
  PAYMENT_GATEWAYS,
  type PaymentGateway,
} from "@workspace/db";
import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { resolveRequestBranchScope, branchScopeWhere } from "../lib/branch-scope";
import { logAuditTrail } from "../lib/audit-logger";
import {
  getAdapter,
  isGatewayImplemented,
  listSupportedGateways,
  loadCredentialsStrict,
} from "../services/payments/gateway-router";
import {
  createIntent,
  ingestWebhook,
  issueRefund,
  PaymentsNotConfiguredError,
} from "../services/payments/service";
import {
  isValidSecretRef,
  maskKeyId,
  MissingSecretError,
  readSecretOptional,
  InvalidSecretRefError,
} from "../services/payments/secret-store";

const ORG_ID_DEFAULT = 1;

const router: IRouter = Router();

function getOrgId(req: any): number {
  return Number(req.user?.orgId ?? req.user?.org_id ?? ORG_ID_DEFAULT);
}

function isKnownGateway(g: string): g is PaymentGateway {
  return (PAYMENT_GATEWAYS as readonly string[]).includes(g);
}

/**
 * Sanitised settings row safe to return to the browser. Strips
 * `secret_ref` / `webhook_secret_ref` to env-var name only and adds a
 * `secretPresent` boolean so the UI can show "Set" / "Missing" without
 * ever seeing the value.
 */
function publicSettings(row: typeof paymentsGatewaySettingsTable.$inferSelect) {
  return {
    id: row.id,
    orgId: row.orgId,
    branchId: row.branchId,
    gateway: row.gateway,
    enabled: row.enabled,
    mode: row.mode,
    keyIdMasked: maskKeyId(row.keyIdMasked),
    keyIdPresent: !!row.keyIdMasked,
    secretRef: row.secretRef,
    secretPresent: !!row.secretRef && !!readSecretOptional(row.secretRef),
    webhookSecretRef: row.webhookSecretRef,
    webhookSecretPresent: !!row.webhookSecretRef && !!readSecretOptional(row.webhookSecretRef),
    defaultForCurrencies: row.defaultForCurrencies ?? [],
    captureMode: row.captureMode,
    lastVerifiedAt: row.lastVerifiedAt,
    lastVerifiedStatus: row.lastVerifiedStatus,
    lastVerifiedError: row.lastVerifiedError,
    notes: row.notes,
    updatedAt: row.updatedAt,
    implemented: isGatewayImplemented(row.gateway as PaymentGateway),
  };
}

// ---------------------------------------------------------------------------
// Admin: list + upsert + verify gateway settings
// ---------------------------------------------------------------------------

router.get("/payments/gateways", requireAuth, requireRbac("admin", null, null, "view"), async (req, res): Promise<void> => {
  const orgId = getOrgId(req);
  const rows = await db
    .select()
    .from(paymentsGatewaySettingsTable)
    .where(eq(paymentsGatewaySettingsTable.orgId, orgId))
    .orderBy(asc(paymentsGatewaySettingsTable.gateway), asc(paymentsGatewaySettingsTable.branchId));
  // Always show every supported gateway, even if no row exists yet, so the
  // admin UI can render "Not configured" cards for both Razorpay and Stripe.
  const byGateway = new Map<string, ReturnType<typeof publicSettings>>();
  for (const row of rows) byGateway.set(row.gateway + ":" + (row.branchId ?? "org"), publicSettings(row));
  const supported = listSupportedGateways();
  const all: ReturnType<typeof publicSettings>[] = [];
  for (const g of PAYMENT_GATEWAYS) {
    const key = g + ":org";
    if (byGateway.has(key)) {
      all.push(byGateway.get(key)!);
    } else {
      all.push({
        id: 0,
        orgId,
        branchId: null,
        gateway: g,
        enabled: false,
        mode: "test",
        keyIdMasked: "",
        keyIdPresent: false,
        secretRef: null,
        secretPresent: false,
        webhookSecretRef: null,
        webhookSecretPresent: false,
        defaultForCurrencies: g === "razorpay" ? ["INR"] : ["USD", "EUR", "GBP", "AED"],
        captureMode: "automatic",
        lastVerifiedAt: null,
        lastVerifiedStatus: null,
        lastVerifiedError: null,
        notes: null,
        updatedAt: null as unknown as Date,
        implemented: supported.includes(g),
      });
    }
    // Also surface any branch-scoped overrides as separate rows.
    for (const row of rows) {
      if (row.gateway === g && row.branchId != null) all.push(publicSettings(row));
    }
  }
  res.json({ gateways: all, supportedNow: supported });
});

router.put("/payments/gateways/:gateway", requireAuth, requireRbac("admin", null, null, "edit"), async (req, res): Promise<void> => {
  const gateway = String(req.params.gateway);
  if (!isKnownGateway(gateway)) {
    res.status(400).json({ error: `Unknown gateway "${gateway}". Allowed: ${PAYMENT_GATEWAYS.join(", ")}` });
    return;
  }
  const orgId = getOrgId(req);
  const userId = (req as any).user?.userId ?? null;
  const branchIdRaw = (req.body?.branchId as number | null | undefined) ?? null;
  const branchId = branchIdRaw == null ? null : Number(branchIdRaw);

  const enabled = !!req.body?.enabled;
  const mode = req.body?.mode === "live" ? "live" : "test";
  const captureMode = req.body?.captureMode === "manual" ? "manual" : "automatic";
  // `keyIdMasked` semantics on PUT:
  //   - undefined / empty → preserve existing value (browser sent back nothing,
  //     usually because the input was empty and the user didn't change it)
  //   - any value containing the U+2026 ellipsis "…" → reject; this is the
  //     masked display value bouncing back, which would corrupt the stored
  //     real key id.
  const rawKeyId = typeof req.body?.keyIdMasked === "string" ? req.body.keyIdMasked.trim() : undefined;
  if (rawKeyId !== undefined && rawKeyId !== "" && rawKeyId.includes("\u2026")) {
    res.status(400).json({
      error:
        "It looks like you saved the masked display value (e.g. \"rzp_test_…1234\") back to the server. " +
        "Please clear the field and paste the full key id from the gateway dashboard, " +
        "or leave the field blank to keep the currently-stored value.",
      code: "MASKED_KEY_ID_ROUNDTRIP",
    });
    return;
  }
  const keyIdMasked = rawKeyId ?? "";
  const secretRef = typeof req.body?.secretRef === "string" ? req.body.secretRef.trim() : "";
  const webhookSecretRef = typeof req.body?.webhookSecretRef === "string" ? req.body.webhookSecretRef.trim() : "";
  const defaultForCurrencies = Array.isArray(req.body?.defaultForCurrencies)
    ? (req.body.defaultForCurrencies as unknown[]).filter((x): x is string => typeof x === "string").map((s) => s.toUpperCase())
    : [];
  const notes = typeof req.body?.notes === "string" ? req.body.notes : null;

  // Reject obviously-bad env-var names early so a typo doesn't get silently
  // saved and then make every subsequent verify fail mysteriously.
  if (secretRef && !isValidSecretRef(secretRef)) {
    res.status(400).json({ error: `secretRef "${secretRef}" must be uppercase letters, digits, and underscores only.` });
    return;
  }
  if (webhookSecretRef && !isValidSecretRef(webhookSecretRef)) {
    res.status(400).json({ error: `webhookSecretRef "${webhookSecretRef}" must be uppercase letters, digits, and underscores only.` });
    return;
  }
  // Look up existing row first so we can preserve fields the client omitted
  // (notably keyIdMasked, where an empty input means "don't change").
  const existing = await db
    .select()
    .from(paymentsGatewaySettingsTable)
    .where(
      and(
        eq(paymentsGatewaySettingsTable.orgId, orgId),
        eq(paymentsGatewaySettingsTable.gateway, gateway),
        branchId == null
          ? sql`${paymentsGatewaySettingsTable.branchId} IS NULL`
          : eq(paymentsGatewaySettingsTable.branchId, branchId),
      ),
    );

  // Effective values used for validation + persistence: client-supplied
  // overrides existing, but if client sent nothing for keyIdMasked, keep
  // whatever is in the DB.
  const effectiveKeyIdMasked = keyIdMasked || existing[0]?.keyIdMasked || "";
  const effectiveSecretRef = secretRef || existing[0]?.secretRef || "";
  const effectiveWebhookSecretRef = webhookSecretRef || existing[0]?.webhookSecretRef || "";

  // Guard: cannot enable a gateway whose secrets aren't actually present in
  // the env. This is the "fail-closed" promise — we never let the admin flip
  // enabled=true while the secret is still unset.
  if (enabled) {
    if (!effectiveKeyIdMasked) { res.status(400).json({ error: "Cannot enable gateway: key id is empty." }); return; }
    if (!effectiveSecretRef || !readSecretOptional(effectiveSecretRef)) {
      res.status(422).json({
        error: `Cannot enable gateway: secret env var "${effectiveSecretRef || "(unset)"}" is not set in the secrets manager. ` +
          `Add it under the Secrets pane and try again — no app restart needed.`,
        code: "MISSING_SECRET",
        envVar: effectiveSecretRef || null,
      });
      return;
    }
    if (!effectiveWebhookSecretRef || !readSecretOptional(effectiveWebhookSecretRef)) {
      res.status(422).json({
        error: `Cannot enable gateway: webhook secret env var "${effectiveWebhookSecretRef || "(unset)"}" is not set in the secrets manager.`,
        code: "MISSING_SECRET",
        envVar: effectiveWebhookSecretRef || null,
      });
      return;
    }
  }
  if (!isGatewayImplemented(gateway) && enabled) {
    res.status(400).json({ error: `Gateway "${gateway}" is not implemented yet — only ${listSupportedGateways().join(", ")} can be enabled today.` });
    return;
  }

  let row;
  if (existing.length > 0) {
    [row] = await db
      .update(paymentsGatewaySettingsTable)
      .set({
        enabled,
        mode,
        captureMode,
        keyIdMasked: effectiveKeyIdMasked || null,
        secretRef: effectiveSecretRef || null,
        webhookSecretRef: effectiveWebhookSecretRef || null,
        defaultForCurrencies,
        notes,
        updatedBy: userId,
      })
      .where(eq(paymentsGatewaySettingsTable.id, existing[0].id))
      .returning();
  } else {
    [row] = await db
      .insert(paymentsGatewaySettingsTable)
      .values({
        orgId,
        branchId,
        gateway,
        enabled,
        mode,
        captureMode,
        keyIdMasked: keyIdMasked || null,
        secretRef: secretRef || null,
        webhookSecretRef: webhookSecretRef || null,
        defaultForCurrencies,
        notes,
        createdBy: userId,
        updatedBy: userId,
      })
      .returning();
  }

  if (row) {
    await logAuditTrail(req, {
      entityType: "payments_gateway_settings",
      entityId: row.id,
      action: existing.length > 0 ? "update" : "create",
      metadata: { gateway, mode, enabled, defaultForCurrencies },
    });
  }

  res.json({ settings: row ? publicSettings(row) : null });
});

router.post("/payments/gateways/:gateway/verify", requireAuth, requireRbac("admin", null, null, "edit"), async (req, res): Promise<void> => {
  const gateway = String(req.params.gateway);
  if (!isKnownGateway(gateway)) { res.status(400).json({ error: "Unknown gateway" }); return; }
  const orgId = getOrgId(req);
  const branchIdRaw = (req.body?.branchId as number | null | undefined) ?? null;

  const [row] = await db
    .select()
    .from(paymentsGatewaySettingsTable)
    .where(
      and(
        eq(paymentsGatewaySettingsTable.orgId, orgId),
        eq(paymentsGatewaySettingsTable.gateway, gateway),
        branchIdRaw == null
          ? sql`${paymentsGatewaySettingsTable.branchId} IS NULL`
          : eq(paymentsGatewaySettingsTable.branchId, Number(branchIdRaw)),
      ),
    );
  if (!row) { res.status(404).json({ error: "Settings row not found — save the configuration first." }); return; }

  const adapter = getAdapter(gateway);
  if (!adapter) { res.status(400).json({ error: `Gateway "${gateway}" is not implemented yet.` }); return; }

  let creds;
  try {
    creds = loadCredentialsStrict(row);
  } catch (e: unknown) {
    if (e instanceof MissingSecretError || e instanceof InvalidSecretRefError) {
      const env = (e as MissingSecretError).envVar ?? null;
      const updated = await db.update(paymentsGatewaySettingsTable)
        .set({ lastVerifiedAt: new Date(), lastVerifiedStatus: "failed", lastVerifiedError: e.message })
        .where(eq(paymentsGatewaySettingsTable.id, row.id))
        .returning();
      res.status(422).json({ ok: false, error: e.message, envVar: env, settings: updated[0] ? publicSettings(updated[0]) : null });
      return;
    }
    throw e;
  }

  const result = await adapter.verifyCredentials(creds);
  const [updated] = await db
    .update(paymentsGatewaySettingsTable)
    .set({
      lastVerifiedAt: new Date(),
      lastVerifiedStatus: result.ok ? "ok" : "failed",
      lastVerifiedError: result.ok ? null : result.details ?? "Unknown error",
    })
    .where(eq(paymentsGatewaySettingsTable.id, row.id))
    .returning();

  res.json({ ok: result.ok, details: result.details, settings: updated ? publicSettings(updated) : null });
});

// ---------------------------------------------------------------------------
// Runtime: intents, status, refund
// ---------------------------------------------------------------------------

router.post("/payments/intents", requireAuth, requireRbac("billing", null, null, "create"), async (req, res): Promise<void> => {
  const orgId = getOrgId(req);
  const branchId = (req as any).user?.branchId ?? null;

  const amountRaw = req.body?.amount;
  const currency = (req.body?.currency as string | undefined)?.toUpperCase() ?? "INR";
  const amount = typeof amountRaw === "string" ? Number(amountRaw) : amountRaw;
  if (typeof amount !== "number" || !Number.isInteger(amount) || amount <= 0) {
    res.status(400).json({
      error:
        "amount must be a positive integer in the currency's smallest unit (paise for INR, cents for USD). " +
        "e.g. ₹499.00 → 49900.",
      code: "INVALID_AMOUNT",
    });
    return;
  }

  try {
    const result = await createIntent({
      orgId,
      branchId,
      currency,
      amount,
      linkedEntity: req.body?.linkedEntity,
      patientId: req.body?.patientId,
      description: req.body?.description,
      metadata: req.body?.metadata,
      preferredGateway: req.body?.gateway,
      createdBy: (req as any).user?.userId,
      patient: req.body?.patient,
    });
    res.status(201).json({
      intentId: result.intent.id,
      gateway: result.intent.gateway,
      gatewayOrderId: result.intent.gatewayOrderId,
      publicKeyId: result.publicKeyId,
      checkoutUrl: result.checkoutUrl,
      amount: result.intent.amount,
      currency: result.intent.currency,
      status: result.intent.status,
      extra: result.extra,
    });
  } catch (e: unknown) {
    if (e instanceof PaymentsNotConfiguredError) {
      res.status(503).json({ error: e.message, code: e.code });
      return;
    }
    const msg = e instanceof Error ? e.message : String(e);
    req.log?.error?.({ err: e }, "createIntent failed");
    res.status(502).json({ error: `Gateway error: ${msg}` });
  }
});

router.get("/payments/intents/:id", requireAuth, requireRbac("billing", null, null, "view"), async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ error: "invalid id" }); return; }
  const orgId = getOrgId(req);
  const scope = resolveRequestBranchScope(req);
  const branchClause = branchScopeWhere(paymentIntentsTable.branchId, scope);
  const conds = [eq(paymentIntentsTable.id, id), eq(paymentIntentsTable.orgId, orgId)];
  if (branchClause) conds.push(branchClause);
  const [intent] = await db.select().from(paymentIntentsTable).where(and(...conds));
  if (!intent) { res.status(404).json({ error: "Not found" }); return; }
  const txns = await db.select().from(paymentTransactionsTable).where(eq(paymentTransactionsTable.intentId, id));
  const refunds = await db.select().from(paymentRefundsTable).where(eq(paymentRefundsTable.intentId, id));
  res.json({ intent, transactions: txns, refunds });
});

router.post("/payments/intents/:id/refund", requireAuth, requireRbac("billing", null, null, "edit"), async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ error: "invalid id" }); return; }
  const orgId = getOrgId(req);
  // Branch scope is enforced here too — without it a billing user in branch A
  // could refund an intent that belongs to branch B (cross-branch IDOR).
  const scope = resolveRequestBranchScope(req);
  const branchClause = branchScopeWhere(paymentIntentsTable.branchId, scope);
  const conds = [eq(paymentIntentsTable.id, id), eq(paymentIntentsTable.orgId, orgId)];
  if (branchClause) conds.push(branchClause);
  const [intent] = await db.select().from(paymentIntentsTable).where(and(...conds));
  if (!intent) { res.status(404).json({ error: "Not found" }); return; }

  // Idempotency: prefer caller-supplied key, fall back to standard
  // `Idempotency-Key` HTTP header. Without one, repeated POSTs from a
  // double-submitted form would issue multiple gateway refunds.
  const idempotencyKeyRaw =
    (typeof req.body?.idempotencyKey === "string" && req.body.idempotencyKey) ||
    (typeof req.headers["idempotency-key"] === "string" && req.headers["idempotency-key"]) ||
    undefined;
  const idempotencyKey = idempotencyKeyRaw ? String(idempotencyKeyRaw).slice(0, 100) : undefined;

  // Amount, when provided, must be a positive integer in minor units.
  let amount: number | undefined;
  if (req.body?.amount != null) {
    const n = typeof req.body.amount === "string" ? Number(req.body.amount) : req.body.amount;
    if (typeof n !== "number" || !Number.isInteger(n) || n <= 0) {
      res.status(400).json({
        error: "amount must be a positive integer in minor units (paise/cents). Omit to refund the full captured amount.",
        code: "INVALID_AMOUNT",
      });
      return;
    }
    amount = n;
  }

  try {
    const r = await issueRefund({
      intentId: id,
      amount,
      reason: req.body?.reason,
      createdBy: (req as any).user?.userId,
      idempotencyKey,
    });
    await logAuditTrail(req, { entityType: "payment_intents", entityId: id, action: "refund", metadata: r });
    res.json(r);
  } catch (e: unknown) {
    const code = (e as { code?: string })?.code;
    const msg = e instanceof Error ? e.message : String(e);
    if (code === "REFUND_EXCEEDS_CAPTURED" || code === "INVALID_REFUND_AMOUNT") {
      res.status(400).json({ error: msg, code });
      return;
    }
    if (code === "PAYMENTS_NOT_CONFIGURED") {
      res.status(503).json({ error: msg, code });
      return;
    }
    res.status(400).json({ error: msg });
  }
});

// ---------------------------------------------------------------------------
// Webhooks (unauthenticated)
// ---------------------------------------------------------------------------
//
// The signature for both Razorpay and Stripe is computed over the *raw* JSON
// bytes — JSON.parse + JSON.stringify will NOT round-trip identically and
// will always fail HMAC. We rely on the `express.json({ verify })` hook in
// `app.ts` to stash a copy of those raw bytes on `req.rawBody`, which we
// then HMAC here.
//
// Auth: none. Authentication is the signature itself. We always return 200
// even on signature failure (logged + stored with signatureVerified=false)
// because gateways aggressively retry on non-2xx responses, which masks the
// actual diagnosis under a flood of duplicates.

router.post(
  "/payments/webhooks/:gateway",
  async (req, res): Promise<void> => {
    const gateway = req.params.gateway;
    if (!isKnownGateway(gateway)) { res.status(404).json({ error: "Unknown gateway" }); return; }
    const adapter = getAdapter(gateway);
    if (!adapter) { res.status(404).json({ error: `Gateway "${gateway}" not implemented` }); return; }

    const rawBody = (req as unknown as { rawBody?: Buffer }).rawBody;
    if (!rawBody || !Buffer.isBuffer(rawBody)) {
      // Should be impossible if app.ts is wired correctly, but guarding
      // here protects HMAC verification from being silently bypassed.
      res.status(200).json({
        received: true,
        ignored: true,
        reason: "Server misconfigured: raw request body unavailable.",
      });
      return;
    }

    // Try every enabled, fully-configured row for this gateway. The first
    // row whose webhook secret produces a matching HMAC wins, and we attribute
    // the event to that row's org/branch. This is the right thing to do for
    // multi-tenant deployments (different secrets per tenant) and is also
    // safe single-tenant.
    const candidateRows = await db
      .select()
      .from(paymentsGatewaySettingsTable)
      .where(
        and(
          eq(paymentsGatewaySettingsTable.gateway, gateway),
          eq(paymentsGatewaySettingsTable.enabled, true),
        ),
      );

    let matched: typeof candidateRows[number] | null = null;
    for (const row of candidateRows) {
      if (!row.webhookSecretRef || !row.secretRef || !row.keyIdMasked) continue;
      const webhookSecret = readSecretOptional(row.webhookSecretRef);
      const keySecret = readSecretOptional(row.secretRef);
      if (!webhookSecret || !keySecret) continue;
      const ok = adapter.verifyWebhookSignature({
        rawBody,
        headers: req.headers,
        creds: {
          keyId: row.keyIdMasked,
          keySecret,
          webhookSecret,
          mode: row.mode === "live" ? "live" : "test",
        },
      });
      if (ok) { matched = row; break; }
    }

    if (!matched) {
      // No enabled, fully-configured row exists OR the signature didn't
      // match any of them. Both cases are intentionally a 200 ignored:
      //   - "not configured" so external gateways stop retrying,
      //   - "bad signature" so an attacker can't probe for tenants by
      //     watching status codes. Verification failures are still logged
      //     server-side via the request logger.
      const reason = candidateRows.length === 0
        ? "Gateway not configured"
        : "Signature did not match any configured webhook secret";
      req.log?.warn?.({ gateway, reason }, "payment webhook not processed");
      res.status(200).json({ received: true, ignored: true, reason });
      return;
    }

    // express.json() has already given us the parsed body. Note that we use
    // the parsed object only for *parsing* the event shape — the HMAC was
    // computed over rawBody above, before we trusted any of this content.
    const parsed: unknown = req.body ?? {};

    const result = await ingestWebhook({
      gateway,
      adapter,
      signatureVerified: true,
      rawJson: parsed,
      orgId: matched.orgId,
      branchId: matched.branchId,
    });
    res.status(200).json({ received: true, ...result, signatureVerified: true });
  },
);

// ---------------------------------------------------------------------------
// Read-only listing (for an admin / finance "all payment intents" tab later)
// ---------------------------------------------------------------------------

router.get("/payments/intents", requireAuth, requireRbac("billing", null, null, "view"), async (req, res): Promise<void> => {
  const orgId = getOrgId(req);
  const scope = resolveRequestBranchScope(req);
  const branchClause = branchScopeWhere(paymentIntentsTable.branchId, scope);
  const conds = [eq(paymentIntentsTable.orgId, orgId)];
  if (branchClause) conds.push(branchClause);
  const status = (req.query.status as string | undefined)?.trim();
  if (status) conds.push(eq(paymentIntentsTable.status, status));
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
  const rows = await db
    .select()
    .from(paymentIntentsTable)
    .where(and(...conds))
    .orderBy(sql`${paymentIntentsTable.createdAt} DESC`)
    .limit(limit);
  res.json({ intents: rows });
});

router.get("/payments/webhook-events", requireAuth, requireRbac("admin", null, null, "view"), async (req, res): Promise<void> => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
  const gateway = req.query.gateway as string | undefined;
  const orgId = getOrgId(req);
  // Webhook events are tenant-scoped: an admin should never see events that
  // landed under another org's webhook secret. Note we deliberately keep
  // org_id NULL events (e.g. unrecognized signatures from a misconfigured
  // gateway) out of the per-tenant view; those are inspected via DB tools.
  const conds: any[] = [eq(paymentWebhookEventsTable.orgId, orgId)];
  if (gateway) conds.push(eq(paymentWebhookEventsTable.gateway, gateway));
  const rows = await db
    .select()
    .from(paymentWebhookEventsTable)
    .where(and(...conds))
    .orderBy(sql`${paymentWebhookEventsTable.receivedAt} DESC`)
    .limit(limit);
  res.json({ events: rows });
});

export default router;
