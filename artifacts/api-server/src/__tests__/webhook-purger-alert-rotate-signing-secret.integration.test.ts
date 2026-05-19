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
  listWebhookAlertDeliveries,
  rotatePurgerAlertSigningSecret,
  runPurgerAlertTest,
  updatePurgerAlertSettings,
} from "../services/webhook-purger-alert";

/**
 * Task #1375 — pin the contract that `rotatePurgerAlertSigningSecret`
 * actually changes which secret is used on the very next alert send.
 * A regression there would silently keep signing with the old secret
 * while admins believe they've rotated, making the audit log
 * misleading during incident response.
 *
 * Strategy: POST a TEST alert with the original secret, rotate, POST
 * another TEST alert, then assert the two audit rows carry different
 * `signature` values that each verify against their respective secret
 * over the captured `<ts>.<body>` payload — and that neither secret
 * verifies the *other* row's signature.
 */

const TAG = `__pad1375__${process.pid}`;
const RECEIVER_BODY = `${TAG}-ack-OK`;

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

async function resetAlertState() {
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

async function readBody(req: IncomingMessage): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function readCurrentSigningSecret(): Promise<string> {
  const r = await pool.query<{ alert_signing_secret: string | null }>(
    `SELECT alert_signing_secret FROM webhook_purger_digest_settings WHERE id = 1`,
  );
  return (r.rows[0]?.alert_signing_secret ?? "").trim();
}

beforeAll(async () => {
  await import("../app");
  for (let i = 0; i < 30; i++) {
    const r = await db.execute(sql`
      SELECT
        (SELECT 1 FROM information_schema.tables WHERE table_name='webhook_purge_runs') AS d
    `);
    if ((r.rows[0] as { d: number | null })?.d) break;
    await new Promise((res) => setTimeout(res, 100));
  }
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
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(async () => {
  received = [];
  await clearOurDeliveries();
  await resetAlertState();
});

describe("Task #1375 — rotatePurgerAlertSigningSecret takes effect on the very next send", () => {
  it("signs the next alert with the rotated secret, not the previous one", async () => {
    const alertUrl = `${baseUrl()}/${TAG}/rotate`;

    // Pin a known initial secret so we can independently verify the
    // first POST without depending on the random bootstrap value.
    const initialSecret = `whsec_${TAG}_initial`;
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
      [initialSecret],
    );

    // 1) First send — must be signed with the initial secret.
    const first = await runPurgerAlertTest("delivery_body");
    expect(first.status).toBe("sent");
    expect(first.webhookCount).toBe(1);

    // 2) Rotate. The next send must use the brand-new secret.
    const rotated = await rotatePurgerAlertSigningSecret();
    expect(rotated).toBeTruthy();
    const newSecret = await readCurrentSigningSecret();
    expect(newSecret).toBeTruthy();
    expect(newSecret).not.toBe(initialSecret);

    // 3) Second send — must be signed with the rotated secret.
    const second = await runPurgerAlertTest("delivery_body");
    expect(second.status).toBe("sent");
    expect(second.webhookCount).toBe(1);

    // Receiver must have seen exactly two POSTs.
    expect(received).toHaveLength(2);

    const audit = await listWebhookAlertDeliveries({
      url: alertUrl,
      limit: 50,
      offset: 0,
    });
    // Newest-first; align with received[] (oldest-first).
    const auditOldestFirst = [...audit.rows].reverse();
    expect(auditOldestFirst).toHaveLength(2);

    const [recvFirst, recvSecond] = received;
    const [rowFirst, rowSecond] = auditOldestFirst;

    // Sanity: every row carries the wire signature header.
    expect(recvFirst.signature).toMatch(/^t=\d+,v1=[0-9a-f]+$/);
    expect(recvSecond.signature).toMatch(/^t=\d+,v1=[0-9a-f]+$/);
    expect(rowFirst.signature).toBe(recvFirst.signature);
    expect(rowSecond.signature).toBe(recvSecond.signature);

    // The two signatures must differ — same body could collide only if
    // the secret didn't actually change.
    expect(rowFirst.signature).not.toBe(rowSecond.signature);

    function parseSig(sig: string) {
      const parts = Object.fromEntries(
        sig.split(",").map((p) => p.split("=") as [string, string]),
      );
      return { t: parts.t, v1: parts.v1 };
    }

    function hmacHex(secret: string, ts: string, body: string): string {
      return createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");
    }

    function sigVerifies(sig: string, secret: string, ts: string, body: string) {
      const { v1 } = parseSig(sig);
      const a = Buffer.from(v1, "hex");
      const b = Buffer.from(hmacHex(secret, ts, body), "hex");
      if (a.length !== b.length) return false;
      return timingSafeEqual(a, b);
    }

    // Row 1 verifies against the *initial* secret over its own
    // captured `<ts>.<body>`.
    expect(parseSig(recvFirst.signature!).t).toBe(recvFirst.timestamp);
    expect(
      sigVerifies(
        rowFirst.signature!,
        initialSecret,
        recvFirst.timestamp!,
        recvFirst.body,
      ),
    ).toBe(true);

    // Row 2 verifies against the *rotated* secret over its own
    // captured `<ts>.<body>`.
    expect(parseSig(recvSecond.signature!).t).toBe(recvSecond.timestamp);
    expect(
      sigVerifies(
        rowSecond.signature!,
        newSecret,
        recvSecond.timestamp!,
        recvSecond.body,
      ),
    ).toBe(true);

    // Crucially, the rotated secret must NOT verify the pre-rotation
    // signature, and the initial secret must NOT verify the
    // post-rotation signature. This is what catches a regression
    // where rotation silently no-ops and both sends keep using the
    // old secret.
    expect(
      sigVerifies(
        rowFirst.signature!,
        newSecret,
        recvFirst.timestamp!,
        recvFirst.body,
      ),
    ).toBe(false);
    expect(
      sigVerifies(
        rowSecond.signature!,
        initialSecret,
        recvSecond.timestamp!,
        recvSecond.body,
      ),
    ).toBe(false);

    // Tidy up settings so unrelated tests don't pick up our URL.
    await updatePurgerAlertSettings({ webhookUrls: [] });
  });
});
