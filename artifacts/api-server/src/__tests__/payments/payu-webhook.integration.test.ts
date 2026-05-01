import "../setup";

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { __testing as payuT } from "../../services/payments/payu-adapter";

/**
 * End-to-end integration: a PayU webhook delivered as
 * `application/x-www-form-urlencoded` against the real Express app must
 *
 *   1. have its raw body preserved by the urlencoded parser (regression for
 *      the previous JSON-only `verify` hook),
 *   2. be matched to a configured gateway settings row by SHA-512 reverse
 *      hash, and
 *   3. flow through `ingestWebhook` so the linked payment_intent transitions
 *      from `created` → `captured`.
 *
 * If any of those wires break in the future the test fails BEFORE PayU
 * traffic hits production.
 */

const TAG = `PAYUWH_${process.pid}`;
const ORG_ID = 1;

let app: any;
let request: any;
let branchId: number;
let intentId: number;
let txnid: string;

// Must satisfy SAFE_REF (`/^[A-Z][A-Z0-9_]{2,63}$/`) in secret-store.ts.
const SECRET_REF = `${TAG}_PAYU_MERCHANT_SALT`;
const WEBHOOK_REF = `${TAG}_PAYU_WEBHOOK_SECRET`;
const MERCHANT_KEY = "merchant_int";
const SALT = "salt_int";

async function exec(q: any) {
  return await (db as any).execute(q);
}

beforeAll(async () => {
  process.env[SECRET_REF] = SALT;
  process.env[WEBHOOK_REF] = SALT;

  const mod = await import("../../app");
  app = mod.default;
  app.use((err: any, _req: any, res: any, _next: any) => {
    if (res.headersSent) return;
    // eslint-disable-next-line no-console
    console.error("ROUTE ERROR:", err?.message);
    res.status(500).json({ error: err?.message ?? "Internal error" });
  });
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);

  const b = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-br`}, ${`${TAG} br`}, 'branch', true) RETURNING id
  `);
  branchId = Number((b.rows[0] as any).id);

  // Configure a fully-formed PayU gateway settings row pointing at the env
  // vars we set above.
  await exec(sql`
    INSERT INTO payments_gateway_settings (
      org_id, branch_id, gateway, enabled, mode,
      key_id_masked, secret_ref, webhook_secret_ref, default_for_currencies
    ) VALUES (
      ${ORG_ID}, ${branchId}, 'payu', true, 'test',
      ${MERCHANT_KEY}, ${SECRET_REF}, ${WEBHOOK_REF}, '["INR"]'::jsonb
    )
  `);

  // A payment intent waiting on a gateway callback. The receiver looks up
  // intents by (gateway, gatewayOrderId), so we use our chosen txnid.
  txnid = `int_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const i = await exec(sql`
    INSERT INTO payment_intents (
      org_id, branch_id, gateway, gateway_order_id, currency, amount, status, metadata
    ) VALUES (
      ${ORG_ID}, ${branchId}, 'payu', ${txnid}, 'INR', 49900, 'created', '{}'::jsonb
    ) RETURNING id
  `);
  intentId = Number((i.rows[0] as any).id);
});

afterAll(async () => {
  await exec(sql`DELETE FROM payment_webhook_events WHERE org_id = ${ORG_ID} AND branch_id = ${branchId}`);
  await exec(sql`DELETE FROM payment_transactions WHERE intent_id = ${intentId}`);
  await exec(sql`DELETE FROM payment_intents WHERE id = ${intentId}`);
  await exec(sql`DELETE FROM payments_gateway_settings WHERE org_id = ${ORG_ID} AND branch_id = ${branchId}`);
  await exec(sql`DELETE FROM auth_branches WHERE id = ${branchId}`);
  delete process.env[SECRET_REF];
  delete process.env[WEBHOOK_REF];
});

describe("/api/payments/webhooks/payu (form-urlencoded integration)", () => {
  it("captures the raw form body, verifies the SHA-512 reverse hash, and ingests the event", async () => {
    const fields: Record<string, string> = {
      key: MERCHANT_KEY,
      txnid,
      amount: "499.00",
      productinfo: "Consultation",
      firstname: "Asha",
      email: "asha@example.com",
      status: "success",
      mihpayid: "PAYU_INT_42",
      mode: "UPI",
      udf1: "",
      udf2: "",
      udf3: "",
      udf4: "",
      udf5: "",
    };
    fields.hash = payuT.computeReverseHash({
      key: fields.key,
      txnid: fields.txnid,
      amount: fields.amount,
      productinfo: fields.productinfo,
      firstname: fields.firstname,
      email: fields.email,
      status: fields.status,
      salt: SALT,
      udfs: [fields.udf1, fields.udf2, fields.udf3, fields.udf4, fields.udf5],
    });

    const res = await request()
      .post("/api/payments/webhooks/payu")
      .set("Content-Type", "application/x-www-form-urlencoded")
      .send(new URLSearchParams(fields).toString());

    // The receiver must respond 200 with signatureVerified:true and NOT
    // ignored:true (the previous behavior, which would silently drop the
    // delivery because the raw body wasn't captured for urlencoded bodies).
    expect(res.status).toBe(200);
    expect(res.body.received).toBe(true);
    expect(res.body.signatureVerified).toBe(true);
    expect(res.body.ignored).toBeFalsy();

    // The intent should now be in a terminal success state and a webhook
    // event row should exist for the gateway. (Service uses "succeeded"
    // for the terminal captured state — see services/payments/service.ts.)
    const intentRow = await exec(sql`
      SELECT status FROM payment_intents WHERE id = ${intentId}
    `);
    const status = (intentRow.rows[0] as any).status as string;
    expect(["captured", "succeeded"]).toContain(status);

    const evtRow = await exec(sql`
      SELECT count(*)::int AS n FROM payment_webhook_events
      WHERE gateway = 'payu' AND org_id = ${ORG_ID}
    `);
    expect(Number((evtRow.rows[0] as any).n)).toBeGreaterThanOrEqual(1);
  });

  it("rejects (200 ignored) a form body whose hash was tampered with", async () => {
    const fields: Record<string, string> = {
      key: MERCHANT_KEY,
      txnid,
      amount: "499.00",
      productinfo: "Consultation",
      firstname: "Asha",
      email: "asha@example.com",
      status: "success",
      mihpayid: "PAYU_INT_99",
      udf1: "",
      udf2: "",
      udf3: "",
      udf4: "",
      udf5: "",
    };
    fields.hash = payuT.computeReverseHash({
      key: fields.key,
      txnid: fields.txnid,
      amount: fields.amount,
      productinfo: fields.productinfo,
      firstname: fields.firstname,
      email: fields.email,
      status: fields.status,
      salt: SALT,
      udfs: [fields.udf1, fields.udf2, fields.udf3, fields.udf4, fields.udf5],
    });
    // Tamper AFTER computing the hash — amount is now 9999.00 but the hash
    // still corresponds to the original 499.00.
    fields.amount = "9999.00";

    const res = await request()
      .post("/api/payments/webhooks/payu")
      .set("Content-Type", "application/x-www-form-urlencoded")
      .send(new URLSearchParams(fields).toString());

    expect(res.status).toBe(200);
    expect(res.body.ignored).toBe(true);
  });
});
