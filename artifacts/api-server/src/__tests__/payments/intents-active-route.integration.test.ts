import "../setup";
import { describe, it, expect, beforeAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import supertest from "supertest";

/**
 * Coverage for GET /api/payments/intents/active — the lookup that powers
 * cancel-and-retry intent *reuse*. When a patient cancels a gateway
 * checkout and re-clicks "Pay online", the client calls this route first;
 * if it returns a still-actionable intent for the same
 * (linkedEntityType, linkedEntityId, amount) tuple, the client reuses it
 * instead of minting a brand-new Stripe/Razorpay order — which would
 * orphan the previous PaymentIntent on every retry.
 *
 * A regression in this route's filter would silently revert to that
 * orphaning behaviour, so we pin the three behaviours the reuse flow
 * depends on:
 *   1. returns the LATEST non-terminal (`requires_action`) intent for a
 *      tuple, and only when it carries the `_checkout` launch metadata;
 *   2. returns `{ intent: null }` when every intent for the tuple is in a
 *      terminal status (succeeded/failed/...);
 *   3. honours the optional `amount` filter so a retry at a different
 *      amount does not accidentally reuse a stale order.
 */

let app: Express;
let request: () => ReturnType<typeof supertest>;

const TAG = `pi_active_${process.pid.toString(36)}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_ID = 1;

// Distinct linked-entity ids per scenario so rows never bleed across
// assertions (the route filters on org + tuple, and ORG 1 is shared).
const BASE = 700_000 + (process.pid % 1000) * 50;
const ENT_LATEST = BASE + 1;
const ENT_TERMINAL = BASE + 2;
const ENT_AMOUNT = BASE + 3;
const ENT_NO_CHECKOUT = BASE + 4;

let orgAdminToken = "";

interface IdRow {
  id: number;
}

async function execId(q: ReturnType<typeof sql>): Promise<number> {
  const r = (await db.execute(q)) as unknown as { rows: IdRow[] };
  return Number(r.rows[0]!.id);
}

const CHECKOUT_META = JSON.stringify({
  _checkout: { publicKeyId: "pk_test_123", checkoutUrl: "https://gw.example/co", extra: { foo: "bar" } },
});

async function insertIntent(opts: {
  linkedEntityId: number;
  amount: number;
  status: string;
  createdAt: string;
  metadata?: string;
}): Promise<number> {
  return execId(sql`
    INSERT INTO payment_intents
      (org_id, branch_id, gateway, gateway_order_id, currency, amount, status,
       linked_entity_type, linked_entity_id, metadata, created_at)
    VALUES
      (${ORG_ID}, NULL, 'stripe', ${`${TAG}_${opts.linkedEntityId}_${opts.amount}_${opts.status}_${opts.createdAt}`},
       'INR', ${opts.amount}, ${opts.status},
       'ipd_advance', ${opts.linkedEntityId},
       ${opts.metadata ?? CHECKOUT_META}::jsonb, ${opts.createdAt}::timestamptz)
    RETURNING id
  `);
}

beforeAll(async () => {
  const mod = await import("../../app");
  app = mod.default as Express;
  request = () => supertest(app);

  const username = `${TAG}-o`;
  const userId = await execId(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${username}, 'x', ${username}, 'org_admin', NULL, true)
    RETURNING id
  `);
  const sessionId = await execId(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userId}, NULL, now(), now() + interval '1 hour', true)
    RETURNING id
  `);
  orgAdminToken = jwt.sign(
    { userId, username, role: "org_admin", branchId: null, sessionId, orgId: ORG_ID },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
});

function activeUrl(linkedEntityId: number, amount?: number): string {
  const qs = new URLSearchParams({
    linkedEntityType: "ipd_advance",
    linkedEntityId: String(linkedEntityId),
  });
  if (amount != null) qs.set("amount", String(amount));
  return `/api/payments/intents/active?${qs}`;
}

describe("GET /api/payments/intents/active — intent reuse lookup", () => {
  it("returns the latest requires_action intent for a tuple", async () => {
    const older = await insertIntent({
      linkedEntityId: ENT_LATEST,
      amount: 500_000,
      status: "requires_action",
      createdAt: "2026-01-01T10:00:00Z",
    });
    const newer = await insertIntent({
      linkedEntityId: ENT_LATEST,
      amount: 500_000,
      status: "requires_action",
      createdAt: "2026-01-02T10:00:00Z",
    });

    const res = await request()
      .get(activeUrl(ENT_LATEST, 500_000))
      .set("Authorization", `Bearer ${orgAdminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.intent).not.toBeNull();
    expect(res.body.intent.intentId).toBe(newer);
    expect(res.body.intent.intentId).not.toBe(older);
    // It surfaces the launch metadata the client needs to re-mount the
    // gateway widget without re-creating the order.
    expect(res.body.intent.status).toBe("requires_action");
    expect(res.body.intent.publicKeyId).toBe("pk_test_123");
    expect(res.body.intent.extra).toEqual({ foo: "bar" });
    expect(res.body.intent.amount).toBe(500_000);
  });

  it("returns null when every intent for the tuple is terminal", async () => {
    await insertIntent({
      linkedEntityId: ENT_TERMINAL,
      amount: 500_000,
      status: "succeeded",
      createdAt: "2026-01-02T10:00:00Z",
    });
    await insertIntent({
      linkedEntityId: ENT_TERMINAL,
      amount: 500_000,
      status: "failed",
      createdAt: "2026-01-01T10:00:00Z",
    });

    const res = await request()
      .get(activeUrl(ENT_TERMINAL, 500_000))
      .set("Authorization", `Bearer ${orgAdminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.intent).toBeNull();
  });

  it("respects the amount filter — a retry at a different amount won't reuse a stale order", async () => {
    const lowIntent = await insertIntent({
      linkedEntityId: ENT_AMOUNT,
      amount: 100_000,
      status: "requires_action",
      createdAt: "2026-01-01T10:00:00Z",
    });
    const highIntent = await insertIntent({
      linkedEntityId: ENT_AMOUNT,
      amount: 900_000,
      status: "requires_action",
      createdAt: "2026-01-02T10:00:00Z",
    });

    // Filtering on the low amount must return the low intent, NOT the
    // newer high one (which would win on created_at without the filter).
    const low = await request()
      .get(activeUrl(ENT_AMOUNT, 100_000))
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(low.status).toBe(200);
    expect(low.body.intent?.intentId).toBe(lowIntent);
    expect(low.body.intent?.amount).toBe(100_000);

    const high = await request()
      .get(activeUrl(ENT_AMOUNT, 900_000))
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(high.status).toBe(200);
    expect(high.body.intent?.intentId).toBe(highIntent);
    expect(high.body.intent?.amount).toBe(900_000);
  });

  it("skips intents missing the _checkout launch metadata (cannot be relaunched)", async () => {
    await insertIntent({
      linkedEntityId: ENT_NO_CHECKOUT,
      amount: 500_000,
      status: "requires_action",
      createdAt: "2026-01-01T10:00:00Z",
      metadata: JSON.stringify({ bedBlockingRequestId: ENT_NO_CHECKOUT }),
    });

    const res = await request()
      .get(activeUrl(ENT_NO_CHECKOUT, 500_000))
      .set("Authorization", `Bearer ${orgAdminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.intent).toBeNull();
  });

  it("rejects a missing linkedEntityId with 400", async () => {
    const res = await request()
      .get("/api/payments/intents/active?linkedEntityType=ipd_advance")
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(res.status).toBe(400);
  });
});
