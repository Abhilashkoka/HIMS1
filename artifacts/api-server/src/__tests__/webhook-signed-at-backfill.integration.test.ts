import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

/**
 * Task #225: backfill stored signing timestamps so old deliveries can
 * be replayed too.
 *
 * Webhook deliveries that pre-date the `signed_at_ts` column can't be
 * replayed byte-for-byte — `replayDelivery` returns 409
 * (`not_replayable`) because the t= component of the signature is
 * unknown. The one-off backfill walks legacy rows with a stored
 * `request_body` and reconstructs a best-effort timestamp from
 * `delivered_at` / `created_at`, marking them
 * `signed_at_backfilled = true` so admins know the signature was
 * reconstructed, not original.
 *
 * This test seeds three legacy rows (one with `delivered_at`, one
 * with only `created_at`, one with no body — should remain
 * unreplayable) plus a row that already has a real
 * `signed_at_ts` (should be left untouched), runs the backfill, and
 * asserts the expected post-state. It then re-runs the backfill and
 * verifies it is a no-op.
 */

const TAG = `__whbf__${process.pid}_${Date.now().toString(36)}`;

let subId = 0;
let orgWideSubId = 0;
const seededDeliveryIds: number[] = [];

interface IdRow { id: number }

async function exec(q: ReturnType<typeof sql>) { return db.execute(q); }

async function execId(q: ReturnType<typeof sql>): Promise<number> {
  const r = (await exec(q)) as unknown as { rows: IdRow[] };
  return Number(r.rows[0]!.id);
}

async function insertDelivery(opts: {
  reqBody: string | null;
  signedAtTs: number | null;
  deliveredAt: string | null;
  createdAt: string;
  subId?: number;
  tooLarge?: boolean;
  signedAtBackfilled?: boolean;
}): Promise<number> {
  const subscriptionId = opts.subId ?? subId;
  const id = await execId(sql`
    INSERT INTO webhook_deliveries (
      subscription_id, event_id, event_type, payload, status,
      attempts, request_body, signed_at_ts, signed_at_backfilled,
      request_body_too_large, delivered_at, created_at
    )
    VALUES (
      ${subscriptionId},
      ${`${TAG}-evt-${seededDeliveryIds.length}`},
      'patient.created',
      '{"hello":"world"}'::jsonb,
      ${opts.deliveredAt ? "delivered" : "failed"},
      1,
      ${opts.reqBody},
      ${opts.signedAtTs},
      ${opts.signedAtBackfilled ?? false},
      ${opts.tooLarge ?? false},
      ${opts.deliveredAt},
      ${opts.createdAt}
    )
    RETURNING id
  `);
  seededDeliveryIds.push(id);
  return id;
}

beforeAll(async () => {
  // Make sure the webhooks tables (and the new `signed_at_backfilled`
  // column) exist before the test seeds rows. The backfill itself
  // calls bootstrapWebhooks too, but we may seed before the first
  // backfill run.
  const { bootstrapWebhooks } = await import("../services/public-api/webhooks");
  await bootstrapWebhooks();

  subId = await execId(sql`
    INSERT INTO webhook_subscriptions
      (org_id, branch_id, url, secret, event_types, active)
    VALUES (1, NULL, ${`https://hooks.example.com/${TAG}`},
            'whsec_test', '{patient.created}'::text[], true)
    RETURNING id
  `);
  orgWideSubId = subId;
});

afterAll(async () => {
  if (seededDeliveryIds.length) {
    await exec(sql`
      DELETE FROM webhook_deliveries
      WHERE id = ANY(${sql.raw(`ARRAY[${seededDeliveryIds.join(",")}]::bigint[]`)})
    `);
  }
  if (orgWideSubId) {
    await exec(sql`DELETE FROM webhook_subscriptions WHERE id = ${orgWideSubId}`);
  }
});

describe("Task #225: backfillWebhookSignedAtTs — end-to-end", () => {
  it("reconstructs signed_at_ts from delivered_at / created_at and flags rows as backfilled", async () => {
    const deliveredAtIso = "2025-03-01T12:00:00.000Z";
    const createdAtIso = "2025-03-01T11:59:00.000Z";

    // Legacy row 1: has both delivered_at and created_at — backfill
    // should prefer delivered_at.
    const legacyDelivered = await insertDelivery({
      reqBody: '{"id":"evt_1","type":"patient.created","data":{"hello":"world"}}',
      signedAtTs: null,
      deliveredAt: deliveredAtIso,
      createdAt: "2025-03-01T11:00:00.000Z",
    });

    // Legacy row 2: failed delivery (no delivered_at) — backfill
    // should fall back to created_at.
    const legacyFailed = await insertDelivery({
      reqBody: '{"id":"evt_2","type":"patient.created","data":{"hello":"world"}}',
      signedAtTs: null,
      deliveredAt: null,
      createdAt: createdAtIso,
    });

    // Legacy row 3: no stored body — must remain unreplayable, not
    // touched by the backfill.
    const legacyNoBody = await insertDelivery({
      reqBody: null,
      signedAtTs: null,
      deliveredAt: deliveredAtIso,
      createdAt: createdAtIso,
    });

    // Already-natively-signed row: must be left untouched.
    const native = await insertDelivery({
      reqBody: '{"id":"evt_4","type":"patient.created","data":{"hello":"world"}}',
      signedAtTs: 1700000000,
      deliveredAt: deliveredAtIso,
      createdAt: createdAtIso,
    });

    // Too-large row: stored body is null because the flusher refused
    // to persist it; must remain unreplayable.
    const tooLarge = await insertDelivery({
      reqBody: null,
      signedAtTs: null,
      deliveredAt: deliveredAtIso,
      createdAt: createdAtIso,
      tooLarge: true,
    });

    const { backfillWebhookSignedAtTs } = await import(
      "../services/webhook-signed-at-backfill"
    );
    await backfillWebhookSignedAtTs();

    const r = await exec(sql`
      SELECT id, signed_at_ts, signed_at_backfilled, request_body
      FROM webhook_deliveries
      WHERE id = ANY(${sql.raw(
        `ARRAY[${[legacyDelivered, legacyFailed, legacyNoBody, native, tooLarge].join(",")}]::bigint[]`,
      )})
    `);
    const byId = new Map<number, {
      signed_at_ts: number | string | null;
      signed_at_backfilled: boolean;
      request_body: string | null;
    }>();
    for (const row of r.rows as Array<{
      id: number; signed_at_ts: number | string | null;
      signed_at_backfilled: boolean; request_body: string | null;
    }>) {
      byId.set(Number(row.id), {
        signed_at_ts: row.signed_at_ts,
        signed_at_backfilled: row.signed_at_backfilled,
        request_body: row.request_body,
      });
    }

    // Legacy delivered row → signed_at_ts derived from delivered_at,
    // flagged as backfilled.
    const ld = byId.get(legacyDelivered)!;
    expect(ld.signed_at_backfilled).toBe(true);
    expect(ld.signed_at_ts).not.toBeNull();
    expect(Number(ld.signed_at_ts)).toBe(
      Math.floor(new Date(deliveredAtIso).getTime() / 1000),
    );

    // Legacy failed row → signed_at_ts derived from created_at.
    const lf = byId.get(legacyFailed)!;
    expect(lf.signed_at_backfilled).toBe(true);
    expect(Number(lf.signed_at_ts)).toBe(
      Math.floor(new Date(createdAtIso).getTime() / 1000),
    );

    // Legacy no-body row → still NULL, still unflagged.
    const lnb = byId.get(legacyNoBody)!;
    expect(lnb.signed_at_ts).toBeNull();
    expect(lnb.signed_at_backfilled).toBe(false);

    // Natively-signed row → untouched.
    const nat = byId.get(native)!;
    expect(Number(nat.signed_at_ts)).toBe(1700000000);
    expect(nat.signed_at_backfilled).toBe(false);

    // Too-large row → still NULL, still unflagged.
    const tl = byId.get(tooLarge)!;
    expect(tl.signed_at_ts).toBeNull();
    expect(tl.signed_at_backfilled).toBe(false);
  });

  it("re-running the backfill is a no-op for already-stamped rows", async () => {
    const deliveredAtIso = "2025-04-01T08:00:00.000Z";
    const id = await insertDelivery({
      reqBody: '{"id":"evt_x","type":"patient.created","data":{}}',
      signedAtTs: null,
      deliveredAt: deliveredAtIso,
      createdAt: "2025-04-01T07:59:00.000Z",
    });

    const { backfillWebhookSignedAtTs } = await import(
      "../services/webhook-signed-at-backfill"
    );
    // First run: stamps the row.
    await backfillWebhookSignedAtTs();
    const after1 = await exec(sql`
      SELECT signed_at_ts, signed_at_backfilled
      FROM webhook_deliveries WHERE id = ${id}
    `);
    const row1 = (after1.rows as Array<{
      signed_at_ts: number | string; signed_at_backfilled: boolean;
    }>)[0]!;
    const stampedTs = Number(row1.signed_at_ts);
    expect(stampedTs).toBe(Math.floor(new Date(deliveredAtIso).getTime() / 1000));
    expect(row1.signed_at_backfilled).toBe(true);

    // Second run: must not change the value.
    await backfillWebhookSignedAtTs();
    const after2 = await exec(sql`
      SELECT signed_at_ts, signed_at_backfilled
      FROM webhook_deliveries WHERE id = ${id}
    `);
    const row2 = (after2.rows as Array<{
      signed_at_ts: number | string; signed_at_backfilled: boolean;
    }>)[0]!;
    expect(Number(row2.signed_at_ts)).toBe(stampedTs);
    expect(row2.signed_at_backfilled).toBe(true);
  });
});

describe("Task #225: replay surface flags backfilled rows distinctly", () => {
  it("getDelivery surfaces signedAtTsBackfilled=true for a backfilled row and replay still succeeds", async () => {
    const deliveredAtIso = "2025-05-01T10:00:00.000Z";
    const reqBody = '{"id":"evt_replay","type":"patient.created","data":{"hello":"world"}}';
    const id = await insertDelivery({
      reqBody,
      signedAtTs: null,
      deliveredAt: deliveredAtIso,
      createdAt: "2025-05-01T09:59:00.000Z",
    });

    const { backfillWebhookSignedAtTs } = await import(
      "../services/webhook-signed-at-backfill"
    );
    const { getDelivery } = await import("../services/public-api/webhooks");

    await backfillWebhookSignedAtTs();

    const detail = await getDelivery(1, id);
    expect(detail.ok).toBe(true);
    if (!detail.ok) return;

    // Replayable now (was not before the backfill ran).
    expect(detail.replayable).toBe(true);
    // Distinctly flagged so the drawer knows the t= was reconstructed.
    expect(detail.signedAtTsBackfilled).toBe(true);
    // Echoed on the row too so list / detail endpoints see it.
    expect(detail.row.signed_at_backfilled).toBe(true);
    // Body bytes are still the original ones.
    expect(detail.requestBody).toBe(reqBody);
    // The t= matches the delivered_at-derived timestamp.
    expect(detail.signedAtTs).toBe(
      Math.floor(new Date(deliveredAtIso).getTime() / 1000),
    );
  });

  it("getDelivery still reports signedAtTsBackfilled=false for a natively-signed row", async () => {
    const reqBody = '{"id":"evt_native","type":"patient.created","data":{}}';
    const id = await insertDelivery({
      reqBody,
      signedAtTs: 1710000000,
      deliveredAt: "2025-05-02T10:00:00.000Z",
      createdAt: "2025-05-02T09:59:00.000Z",
    });

    const { getDelivery } = await import("../services/public-api/webhooks");
    const detail = await getDelivery(1, id);
    expect(detail.ok).toBe(true);
    if (!detail.ok) return;

    expect(detail.replayable).toBe(true);
    expect(detail.signedAtTsBackfilled).toBe(false);
    expect(detail.signedAtTs).toBe(1710000000);
  });
});

describe("Task #827: signed_at_ts backfill run summary is persisted", () => {
  it("records the latest run and accumulates cumulative totals across runs", async () => {
    const { backfillWebhookSignedAtTs, getSignedAtBackfillStatus } =
      await import("../services/webhook-signed-at-backfill").then(async (m) => ({
        backfillWebhookSignedAtTs: m.backfillWebhookSignedAtTs,
        getSignedAtBackfillStatus: (
          await import("../services/public-api/webhooks")
        ).getSignedAtBackfillStatus,
      }));

    // Seed two fresh legacy rows that the next run will reconstruct.
    await insertDelivery({
      reqBody: '{"id":"evt_s1","type":"patient.created","data":{}}',
      signedAtTs: null,
      deliveredAt: "2026-01-01T10:00:00.000Z",
      createdAt: "2026-01-01T09:59:00.000Z",
    });
    await insertDelivery({
      reqBody: '{"id":"evt_s2","type":"patient.created","data":{}}',
      signedAtTs: null,
      deliveredAt: "2026-01-01T10:01:00.000Z",
      createdAt: "2026-01-01T09:59:00.000Z",
    });

    const before = await getSignedAtBackfillStatus();

    const run = await backfillWebhookSignedAtTs();
    // The run reconstructed at least the two rows we just seeded.
    expect(run.rows).toBeGreaterThanOrEqual(2);
    expect(run.durationMs).toBeGreaterThanOrEqual(0);

    const after = await getSignedAtBackfillStatus();
    expect(after.lastRunAt).not.toBeNull();
    expect(after.lastRunRows).toBe(run.rows);
    expect(after.runCount).toBe(before.runCount + 1);
    expect(after.cumulativeRows).toBe(before.cumulativeRows + run.rows);

    // A second run finds nothing left to stamp but still advances the
    // run count and refreshes the "last run" timestamp (latest-wins).
    const run2 = await backfillWebhookSignedAtTs();
    expect(run2.rows).toBe(0);
    const after2 = await getSignedAtBackfillStatus();
    expect(after2.lastRunRows).toBe(0);
    expect(after2.runCount).toBe(after.runCount + 1);
    // Cumulative is unchanged by a no-op run.
    expect(after2.cumulativeRows).toBe(after.cumulativeRows);
  });
});
