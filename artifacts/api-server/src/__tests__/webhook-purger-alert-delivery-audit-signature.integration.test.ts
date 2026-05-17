import "./setup";
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";

vi.mock("../services/email", () => ({
  isEmailConfigured: () => false,
  sendMail: vi.fn(async () => true),
  getMailTransport: () => null,
}));

import { createServer, type Server, type IncomingMessage } from "http";
import { AddressInfo } from "net";
import { createHmac, timingSafeEqual } from "crypto";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import {
  DEFAULT_DELIVERY_MAX_ROWS,
  DEFAULT_DELIVERY_RETENTION_DAYS,
  listWebhookAlertDeliveries,
  pruneOldWebhookDeliveries,
  runPurgerAlertTest,
  tickPurgerAlerts,
  updatePurgerAlertSettings,
} from "../services/webhook-purger-alert";

/**
 * Task #1351 — pin the contract that every outbound purger-alert webhook
 * POST is durably recorded in `webhook_purger_alert_delivery` with the
 * EXACT signature the receiver actually saw on the wire, plus the URL,
 * HTTP status, kind, and the response-body snippet the receiver
 * returned. Without an automated check a future refactor of
 * `postPurgerAlertWebhook` / `recordWebhookDelivery` could silently
 * drift the persisted signature away from the header value, breaking
 * the audit log's promise that admins can replay/verify any past
 * delivery in a dispute.
 *
 * Coverage also pins `pruneOldWebhookDeliveries` against its two
 * env-knob bounds (retention days + absolute row cap) so the
 * append-only audit log stays bounded over years.
 */

const TAG = `__pad1351__${process.pid}`;
const RECEIVER_BODY = `${TAG}-ack-OK-snippet`;

interface Captured {
  path: string;
  signature: string | null;
  timestamp: string | null;
  body: string;
}

let server: Server;
let port = 0;
let received: Captured[] = [];

function baseUrl(): string {
  return `http://127.0.0.1:${port}`;
}

async function clearOurDeliveries() {
  await pool.query(
    `DELETE FROM webhook_purger_alert_delivery WHERE url LIKE $1`,
    [`http://127.0.0.1:%/${TAG}/%`],
  );
}

async function clearPurgeRuns() {
  await pool.query(
    `DELETE FROM webhook_purge_runs WHERE error LIKE $1 OR error IS NULL`,
    [`${TAG}%`],
  );
  await pool.query(
    `DELETE FROM webhook_shared_view_events_purge_history WHERE error LIKE $1 OR error IS NULL`,
    [`${TAG}%`],
  );
  await pool.query(`DELETE FROM webhook_filter_rescue_purge_state WHERE id = 1`);
}

async function resetAlertState() {
  // Ensure the table exists and is in a known healthy state per purger.
  await db.execute(sql`
    INSERT INTO webhook_purger_alert_state (purger_type, state)
    VALUES ('delivery_body', 'healthy'),
           ('shared_view_events', 'healthy'),
           ('filter_rescue', 'healthy')
    ON CONFLICT (purger_type) DO UPDATE SET
      state = 'healthy',
      state_since = NOW(),
      last_kind = NULL,
      last_message = NULL,
      last_alert_sent_at = NULL,
      last_recovery_sent_at = NULL,
      updated_at = NOW()
  `);
}

async function seedDeliveryRun(minAgo: number, success: boolean) {
  await pool.query(
    `INSERT INTO webhook_purge_runs (ran_at, cleared, duration_ms, success, error)
     VALUES (NOW() - ($1 || ' minutes')::interval, $2, 5, $3, $4)`,
    [minAgo, success ? 1 : 0, success, success ? null : `${TAG}-boom`],
  );
}

async function readBody(req: IncomingMessage): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

beforeAll(async () => {
  // Boot the api-server app once so all bootstrap tables (webhook_*) exist.
  await import("../app");
  for (let i = 0; i < 30; i++) {
    const r = await db.execute(sql`
      SELECT
        (SELECT 1 FROM information_schema.tables WHERE table_name='webhook_purge_runs') AS d
    `);
    if ((r.rows[0] as { d: number | null })?.d) break;
    await new Promise((res) => setTimeout(res, 100));
  }
  // Force-create the audit table even before the first real POST.
  await listWebhookAlertDeliveries({ limit: 1, offset: 0 });

  server = createServer(async (req, res) => {
    const body = await readBody(req);
    received.push({
      path: req.url || "",
      signature: (req.headers["x-hims-signature"] as string) ?? null,
      timestamp: (req.headers["x-hims-timestamp"] as string) ?? null,
      body,
    });
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/plain");
    res.end(RECEIVER_BODY);
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  await clearOurDeliveries();
  await clearPurgeRuns();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(async () => {
  received = [];
  await clearOurDeliveries();
  await clearPurgeRuns();
  await resetAlertState();
});

describe("Task #1351 — webhook_purger_alert_delivery records the exact signature we sent", () => {
  it("captures the same X-HIMS-Signature, URL, kind, status, and response snippet for alert + recovery + test sends", async () => {
    const alertUrl = `${baseUrl()}/${TAG}/alert`;

    // Configure one webhook URL with a known signing secret so we can
    // independently recompute and verify each persisted signature.
    // `updatePurgerAlertSettings` doesn't expose the secret in its patch
    // shape (admins rotate via `rotatePurgerAlertSigningSecret`), so we
    // pin the secret directly via SQL for deterministic verification.
    const secret = `whsec_${TAG}_alert_signing_secret`;
    await updatePurgerAlertSettings({
      alertEnabled: true,
      stallMinutes: 60,
      consecutiveFailures: 3,
      extraRecipients: [],
      webhookUrls: [alertUrl],
    });
    await pool.query(
      `UPDATE webhook_purger_digest_settings
          SET alert_signing_secret = $1, updated_at = NOW()
        WHERE id = 1`,
      [secret],
    );

    // 1) Drive an ALERT — seed a stale successful tick so the
    //    delivery-body purger evaluates as stalled.
    await seedDeliveryRun(180, true);
    const alertTick = await tickPurgerAlerts();
    expect(alertTick.alertWebhooksSent).toBeGreaterThanOrEqual(1);

    // 2) Drive a RECOVERY — fresh successful tick flips the state back.
    await seedDeliveryRun(0, true);
    const recoveryTick = await tickPurgerAlerts();
    expect(recoveryTick.recoveryWebhooksSent).toBeGreaterThanOrEqual(1);

    // 3) Drive a TEST send via the synthetic test path.
    const testRes = await runPurgerAlertTest("delivery_body");
    expect(testRes.status).toBe("sent");
    expect(testRes.webhookCount).toBe(1);

    // The receiver must have seen exactly three POSTs in this order.
    expect(received).toHaveLength(3);

    const audit = await listWebhookAlertDeliveries({
      url: alertUrl,
      limit: 50,
      offset: 0,
    });
    // Newest-first; line up with received[] (oldest-first) by reversing.
    const auditOldestFirst = [...audit.rows].reverse();
    expect(auditOldestFirst).toHaveLength(3);

    const expectedKinds = ["stall", "recovery", "test"] as const;
    for (let i = 0; i < 3; i++) {
      const recv = received[i];
      const row = auditOldestFirst[i];

      // URL persisted exactly as configured.
      expect(row.url).toBe(alertUrl);
      expect(recv.path).toBe(`/${TAG}/alert`);

      // Kind matches the trigger that drove this POST.
      expect(row.kind).toBe(expectedKinds[i]);
      expect(row.purger).toBe("delivery_body");

      // Receiver returned 200 with the known ack body; both must be
      // persisted byte-for-byte (subject to the 500-char snippet cap).
      expect(row.success).toBe(true);
      expect(row.statusCode).toBe(200);
      expect(row.responseSnippet).toBe(RECEIVER_BODY);

      // The exact `X-HIMS-Signature` header the receiver saw must equal
      // the value persisted in the audit log — this is the contract the
      // dispute-resolution flow relies on.
      expect(recv.signature).toMatch(/^t=\d+,v1=[0-9a-f]+$/);
      expect(row.signature).toBe(recv.signature);

      // And that signature must verify against the configured secret
      // over `<ts>.<body>` — proves the persisted value really is the
      // signature we POSTed, not just a header we echoed.
      const parts = Object.fromEntries(
        recv.signature!.split(",").map((p) => p.split("=") as [string, string]),
      );
      expect(parts.t).toBe(recv.timestamp);
      const expectedHex = createHmac("sha256", secret)
        .update(`${recv.timestamp}.${recv.body}`)
        .digest("hex");
      const a = Buffer.from(parts.v1, "hex");
      const b = Buffer.from(expectedHex, "hex");
      expect(a.length).toBe(b.length);
      expect(timingSafeEqual(a, b)).toBe(true);
    }

    // Tidy up settings so unrelated tests don't pick up our URL.
    await updatePurgerAlertSettings({ webhookUrls: [] });
  });
});

describe("Task #1351 — pruneOldWebhookDeliveries honors env knobs", () => {
  const RETENTION_ENV = "WEBHOOK_PURGER_ALERT_DELIVERY_RETENTION_DAYS";
  const MAX_ROWS_ENV = "WEBHOOK_PURGER_ALERT_DELIVERY_MAX_ROWS";

  beforeEach(() => {
    delete process.env[RETENTION_ENV];
    delete process.env[MAX_ROWS_ENV];
  });

  afterAll(() => {
    delete process.env[RETENTION_ENV];
    delete process.env[MAX_ROWS_ENV];
  });

  // All retention-test rows share a URL so the "preserve latest
  // success+error per URL" rule in pruneOldWebhookDeliveries only
  // preserves one error row per call — keeping the env-driven
  // retention assertion meaningful. The cap test seeds separately and
  // can use unique URLs (overflow ignores preservation).
  async function seedAuditRow(daysAgo: number, idx: number) {
    await pool.query(
      `INSERT INTO webhook_purger_alert_delivery
         (url, purger, kind, success, status_code, error,
          signature, response_snippet, sent_at)
       VALUES
         ($1, 'delivery_body', 'stall', false, 500, 'HTTP 500: boom',
          't=1,v1=aa', 'snippet', NOW() - ($2 || ' days')::interval)`,
      [`http://127.0.0.1:0/${TAG}/prune-${idx}`, daysAgo],
    );
  }

  async function seedSharedAuditRow(daysAgo: number) {
    await pool.query(
      `INSERT INTO webhook_purger_alert_delivery
         (url, purger, kind, success, status_code, error,
          signature, response_snippet, sent_at)
       VALUES
         ($1, 'delivery_body', 'stall', false, 500, 'HTTP 500: boom',
          't=1,v1=aa', 'snippet', NOW() - ($2 || ' days')::interval)`,
      [`http://127.0.0.1:0/${TAG}/prune-shared`, daysAgo],
    );
  }

  it("deletes rows older than WEBHOOK_PURGER_ALERT_DELIVERY_RETENTION_DAYS", async () => {
    process.env[RETENTION_ENV] = "7";
    process.env[MAX_ROWS_ENV] = "10000"; // out of the way

    // 3 rows older than 7 days, 2 rows well within retention. Rows
    // share a URL so the "preserve latest error per URL" rule keeps
    // exactly one ancient row (daysAgo=0, which is already within
    // retention) without inflating the survivor count.
    await seedSharedAuditRow(30);
    await seedSharedAuditRow(15);
    await seedSharedAuditRow(8);
    await seedSharedAuditRow(1);
    await seedSharedAuditRow(0);

    const stats = await pruneOldWebhookDeliveries();
    expect(stats.expiredRemoved).toBe(3);
    expect(stats.overflowRemoved).toBe(0);

    const r = await pool.query(
      `SELECT COUNT(*)::int AS n FROM webhook_purger_alert_delivery
        WHERE url = $1`,
      [`http://127.0.0.1:0/${TAG}/prune-shared`],
    );
    expect(Number((r.rows[0] as { n: number }).n)).toBe(2);
  });

  it("caps the table at WEBHOOK_PURGER_ALERT_DELIVERY_MAX_ROWS, keeping the newest", async () => {
    // Retention is far enough back that nothing is "expired" here.
    process.env[RETENTION_ENV] = "365";
    process.env[MAX_ROWS_ENV] = "2";

    // Seed 5 fresh rows; the prune must keep only the 2 newest *across
    // the whole table*, so we first clear any noise leftover from
    // earlier suites that share the schema.
    await pool.query(`DELETE FROM webhook_purger_alert_delivery`);
    for (let i = 0; i < 5; i++) {
      // Older rows get larger daysAgo so DESC ordering is deterministic.
      await seedAuditRow(i, i);
    }

    const stats = await pruneOldWebhookDeliveries();
    expect(stats.expiredRemoved).toBe(0);
    expect(stats.overflowRemoved).toBe(3);

    const r = await pool.query(
      `SELECT url FROM webhook_purger_alert_delivery
        ORDER BY sent_at DESC, id DESC`,
    );
    const remaining = (r.rows as Array<{ url: string }>).map((row) => row.url);
    expect(remaining).toHaveLength(2);
    // The two newest seeded rows (daysAgo = 0 and 1) survive; older
    // ones are pruned.
    expect(remaining[0]).toBe(`http://127.0.0.1:0/${TAG}/prune-0`);
    expect(remaining[1]).toBe(`http://127.0.0.1:0/${TAG}/prune-1`);
  });

  it("exposes sensible defaults when the env knobs are unset", () => {
    expect(DEFAULT_DELIVERY_RETENTION_DAYS).toBe(90);
    expect(DEFAULT_DELIVERY_MAX_ROWS).toBe(10_000);
  });
});
