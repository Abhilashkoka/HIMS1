/**
 * Gateway selection + credential resolution.
 *
 * Given (orgId, branchId, currency, optional preferredGateway), find the
 * configured gateway settings row and resolve its secrets. Returns null if
 * payments are not configured — the route layer turns that into a 503
 * "Payments not configured" so unrelated HMS flows never crash.
 */

import { and, desc, eq, sql } from "drizzle-orm";
import {
  db,
  paymentsGatewaySettingsTable,
  type PaymentGateway,
  type PaymentsGatewaySettings,
} from "@workspace/db";
import { payuAdapter } from "./payu-adapter";
import { phonepeAdapter } from "./phonepe-adapter";
import { razorpayAdapter } from "./razorpay-adapter";
import { stripeAdapter } from "./stripe-adapter";
import { payuAdapter } from "./payu-adapter";
import { phonepeAdapter } from "./phonepe-adapter";
import {
  MissingSecretError,
  readSecret,
  readSecretOptional,
} from "./secret-store";
import type { GatewayAdapter, GatewayCredentials } from "./types";

const ADAPTERS: Record<PaymentGateway, GatewayAdapter | null> = {
  razorpay: razorpayAdapter,
  stripe: stripeAdapter,
  payu: payuAdapter,
  phonepe: phonepeAdapter,
};

export function getAdapter(gateway: PaymentGateway): GatewayAdapter | null {
  return ADAPTERS[gateway] ?? null;
}

export function listSupportedGateways(): PaymentGateway[] {
  return (Object.keys(ADAPTERS) as PaymentGateway[]).filter((g) => ADAPTERS[g] !== null);
}

export function isGatewayImplemented(gateway: PaymentGateway): boolean {
  return ADAPTERS[gateway] !== null;
}

export interface ResolvedGateway {
  settings: PaymentsGatewaySettings;
  adapter: GatewayAdapter;
  creds: GatewayCredentials;
}

export interface GatewayLookupOpts {
  orgId: number;
  branchId: number | null;
  currency: string;
  preferredGateway?: PaymentGateway;
}

/**
 * Pick the right gateway settings row for a payment.
 *
 * Resolution order:
 *   1. If `preferredGateway` is given, look for an enabled row for it (branch-
 *      specific first, then org-wide).
 *   2. Otherwise, find any enabled row whose `default_for_currencies` contains
 *      the target currency (branch-specific first, then org-wide).
 *
 * Returns null if no enabled, fully-configured gateway is found.
 */
export async function resolveGateway(opts: GatewayLookupOpts): Promise<ResolvedGateway | null> {
  const currency = opts.currency.toUpperCase();
  const conds = [eq(paymentsGatewaySettingsTable.orgId, opts.orgId), eq(paymentsGatewaySettingsTable.enabled, true)];
  if (opts.preferredGateway) {
    conds.push(eq(paymentsGatewaySettingsTable.gateway, opts.preferredGateway));
  } else {
    conds.push(sql`${paymentsGatewaySettingsTable.defaultForCurrencies}::jsonb @> ${JSON.stringify([currency])}::jsonb`);
  }
  const rows = await db
    .select()
    .from(paymentsGatewaySettingsTable)
    .where(and(...conds))
    // Branch-specific (non-null branchId matching ours) wins over org-wide
    // (null branchId). NULLs LAST does that for us.
    .orderBy(sql`${paymentsGatewaySettingsTable.branchId} IS NULL`, desc(paymentsGatewaySettingsTable.id));

  for (const row of rows) {
    if (row.branchId != null && row.branchId !== opts.branchId) continue;
    const adapter = getAdapter(row.gateway as PaymentGateway);
    if (!adapter) continue;
    const creds = tryLoadCredentials(row);
    if (!creds) continue;
    return { settings: row, adapter, creds };
  }
  return null;
}

/**
 * Load creds for a settings row. Returns null if either secret env var is
 * unset — caller should treat that as "gateway disabled".
 */
function tryLoadCredentials(row: PaymentsGatewaySettings): GatewayCredentials | null {
  if (!row.keyIdMasked || !row.secretRef || !row.webhookSecretRef) return null;
  const keySecret = readSecretOptional(row.secretRef);
  const webhookSecret = readSecretOptional(row.webhookSecretRef);
  if (!keySecret || !webhookSecret) return null;
  return {
    keyId: row.keyIdMasked,
    keySecret,
    webhookSecret,
    mode: (row.mode === "live" ? "live" : "test"),
    secretRef: row.secretRef,
  };
}

/**
 * Strict version that throws a `MissingSecretError` when secrets are unset.
 * Used by the admin "Verify" endpoint, where the precise missing var name is
 * the most useful thing to surface.
 */
export function loadCredentialsStrict(row: PaymentsGatewaySettings): GatewayCredentials {
  if (!row.secretRef) throw new MissingSecretError("(secret_ref unset)", "No secret env var configured for this gateway.");
  if (!row.webhookSecretRef) throw new MissingSecretError("(webhook_secret_ref unset)", "No webhook secret env var configured for this gateway.");
  if (!row.keyIdMasked) throw new MissingSecretError("(key_id unset)", "No public key id configured for this gateway.");
  return {
    keyId: row.keyIdMasked,
    keySecret: readSecret(row.secretRef),
    webhookSecret: readSecret(row.webhookSecretRef),
    mode: (row.mode === "live" ? "live" : "test"),
    secretRef: row.secretRef,
  };
}
