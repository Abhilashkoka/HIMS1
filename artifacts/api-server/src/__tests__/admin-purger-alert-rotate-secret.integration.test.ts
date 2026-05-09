import "./setup";
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  afterEach,
  vi,
} from "vitest";
import { createHmac, timingSafeEqual } from "crypto";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";

/**
 * Task #1333 — integration coverage for the rotate-secret admin
 * endpoint. The unit suite (webhook-purger-alert-signing.test.ts)
 * proves the outbound POST signs `<ts>.<body>` correctly, but nothing
 * verifies that:
 *   1. POST /api/admin/webhook-purger-alert-settings/rotate-secret
 *      actually rotates the persisted secret end-to-end through the
 *      Express stack (auth middleware → adminOnly → handler → DB).
 *   2. The very next outbound webhook POST signs with the NEW secret,
 *      which is what receivers are validating against.
 *
 * If either of these regresses, signed alerts silently fail receiver
 * verification on the other side and on-call would never know.
 */

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const TAG = `__rotate__${process.pid}`;

let app: any;
let request: any;

let adminUserId = 0;
let adminSessionId = 0;
let adminToken = "";

let savedWebhookUrls: string[] = [];
let savedSigningSecret = "";

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);

  // Seed an org_admin and a session so requireAuth + adminOnly both
  // pass. Username is namespaced with TAG so re-runs in the same DB
  // don't collide.
  const u = await db.execute(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-adm`}, 'x', ${`${TAG}-adm`}, 'org_admin', NULL, true) RETURNING id
  `);
  adminUserId = Number((u.rows[0] as { id: number }).id);
  const s = await db.execute(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${adminUserId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  adminSessionId = Number((s.rows[0] as { id: number }).id);
  adminToken = jwt.sign(
    {
      userId: adminUserId,
      username: `${TAG}-adm`,
      role: "org_admin",
      branchId: null,
      sessionId: adminSessionId,
      orgId: 1,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  // Snapshot the singleton settings row so the suite can put it back
  // for tests that share this row (signing secret + webhook URLs).
  const { getPurgerAlertSettings } = await import(
    "../services/webhook-purger-alert"
  );
  const cur = await getPurgerAlertSettings();
  savedWebhookUrls = cur.webhookUrls;
  savedSigningSecret = cur.signingSecret;
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  try {
    if (savedSigningSecret) {
      await pool.query(
        `UPDATE webhook_purger_digest_settings
            SET alert_signing_secret = $1, updated_at = NOW()
          WHERE id = 1`,
        [savedSigningSecret],
      );
    }
    const { updatePurgerAlertSettings } = await import(
      "../services/webhook-purger-alert"
    );
    await updatePurgerAlertSettings({ webhookUrls: savedWebhookUrls });
  } catch {
    /* best-effort */
  }
  try {
    if (adminUserId) {
      await pool.query(`DELETE FROM auth_sessions WHERE user_id = $1`, [
        adminUserId,
      ]);
      await pool.query(`DELETE FROM auth_users WHERE id = $1`, [adminUserId]);
    }
  } catch {
    /* best-effort */
  }
});

describe("POST /api/admin/webhook-purger-alert-settings/rotate-secret (Task #1333)", () => {
  it("rotates the persisted signing secret and returns the new value", async () => {
    // Capture the secret seen at the moment of rotation, not at suite
    // start, so the test is robust against another test rotating in
    // between.
    const before = await request()
      .get(`/api/admin/webhook-purger-alert-settings`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(before.status).toBe(200);
    const oldSecret: string = before.body.signingSecret;
    expect(typeof oldSecret).toBe("string");
    expect(oldSecret.length).toBeGreaterThan(0);

    const r = await request()
      .post(`/api/admin/webhook-purger-alert-settings/rotate-secret`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({});
    expect(r.status).toBe(200);
    const newSecret: string = r.body.signingSecret;
    expect(typeof newSecret).toBe("string");
    expect(newSecret.length).toBeGreaterThan(0);
    expect(newSecret).not.toBe(oldSecret);
    // Backfill mints `whsec_<base64url>` so the rotated value should
    // follow the same convention.
    expect(newSecret).toMatch(/^whsec_/);

    // A subsequent GET must surface the same new secret (i.e. it was
    // actually persisted, not just returned in-memory).
    const after = await request()
      .get(`/api/admin/webhook-purger-alert-settings`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(after.status).toBe(200);
    expect(after.body.signingSecret).toBe(newSecret);
  });

  it("rejects non-admin callers", async () => {
    // Spin a finance_user whose role does not satisfy adminOnly.
    const u = await db.execute(sql`
      INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
      VALUES (${`${TAG}-fin`}, 'x', ${`${TAG}-fin`}, 'finance_user', NULL, true) RETURNING id
    `);
    const finUserId = Number((u.rows[0] as { id: number }).id);
    const s = await db.execute(sql`
      INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
      VALUES (${finUserId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
    `);
    const finSessionId = Number((s.rows[0] as { id: number }).id);
    const finToken = jwt.sign(
      {
        userId: finUserId,
        username: `${TAG}-fin`,
        role: "finance_user",
        branchId: null,
        sessionId: finSessionId,
        orgId: 1,
      },
      JWT_SECRET,
      { expiresIn: "1h" },
    );

    const r = await request()
      .post(`/api/admin/webhook-purger-alert-settings/rotate-secret`)
      .set("Authorization", `Bearer ${finToken}`)
      .send({});
    expect([401, 403]).toContain(r.status);

    await pool.query(`DELETE FROM auth_sessions WHERE user_id = $1`, [
      finUserId,
    ]);
    await pool.query(`DELETE FROM auth_users WHERE id = $1`, [finUserId]);
  });

  it("subsequent webhook POSTs sign `<ts>.<body>` with the rotated secret", async () => {
    // Configure a webhook URL on the singleton row so the test alert
    // actually fans out to a fetchable destination. The URL never
    // resolves anywhere because we stub `fetch`.
    const { updatePurgerAlertSettings, runPurgerAlertTest } = await import(
      "../services/webhook-purger-alert"
    );
    const TEST_URL = "https://example.invalid/rotate-test-hook";
    await updatePurgerAlertSettings({ webhookUrls: [TEST_URL] });

    // Rotate via the HTTP endpoint so we exercise the real surface.
    const rot = await request()
      .post(`/api/admin/webhook-purger-alert-settings/rotate-secret`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({});
    expect(rot.status).toBe(200);
    const rotatedSecret: string = rot.body.signingSecret;
    expect(rotatedSecret).toMatch(/^whsec_/);

    // Stub fetch so nothing actually leaves the test, capture the
    // headers + body the next outbound POST would send.
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("", { status: 200 }));

    const result = await runPurgerAlertTest("delivery_body");
    // We only care that the POST happened with the correct signature;
    // status may be `sent` or `send_failed` depending on whether SMTP
    // is configured, both are fine here.
    expect(["sent", "send_failed", "skipped_email_disabled"]).toContain(
      result.status,
    );

    const calls = fetchMock.mock.calls.filter(
      ([url]) => String(url) === TEST_URL,
    );
    expect(calls.length).toBe(1);
    const init = calls[0][1] as RequestInit;
    const headers = init.headers as Record<string, string>;
    const ts = headers["X-HIMS-Timestamp"];
    const sig = headers["X-HIMS-Signature"];
    expect(ts).toMatch(/^\d+$/);
    expect(sig).toMatch(/^t=\d+,v1=[0-9a-f]+$/);

    const parts = Object.fromEntries(
      sig.split(",").map((p) => p.split("=") as [string, string]),
    );
    expect(parts.t).toBe(ts);

    const body = init.body as string;
    const expected = createHmac("sha256", rotatedSecret)
      .update(`${ts}.${body}`)
      .digest("hex");
    const a = Buffer.from(parts.v1, "hex");
    const b = Buffer.from(expected, "hex");
    expect(a.length).toBe(b.length);
    expect(timingSafeEqual(a, b)).toBe(true);

    // The OLD secret must no longer verify — proves the rotation
    // actually swapped the key the post path reads from, not just the
    // value the GET surfaces.
    if (savedSigningSecret && savedSigningSecret !== rotatedSecret) {
      const wrong = createHmac("sha256", savedSigningSecret)
        .update(`${ts}.${body}`)
        .digest("hex");
      expect(wrong).not.toBe(parts.v1);
    }
  });
});
