import { test, expect } from "@playwright/test";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

// Task #1343 — Playwright coverage for the Administration → Purger
// Digest "Send test alert" UI surface. Task #1304 covered the backend
// fan-out (`runPurgerAlertTest`) and the per-URL aggregation
// (`listWebhookDeliverySummaries`) at the integration level, but
// nothing exercises the React rendering itself: a CSS regression that
// hides the "Last test results" list, or a refactor that drops the
// "Per-URL delivery status" grid back to aggregate counts, would slip
// through every existing suite.
//
// What this spec proves end-to-end:
//   1. Two real local HTTP servers (one returning 200, one returning
//      500 with a known error body) are seeded as `alert_webhook_urls`
//      on the singleton purger digest settings row.
//   2. Clicking the visible "Send test alert" button in the
//      Administration page actually POSTs the synthetic payload to
//      both servers — proven by the request counters incrementing.
//   3. The "Last test results" list (`card-purger-alert-test-results`)
//      shows BOTH URLs side-by-side: the healthy one as "Pass" with
//      its HTTP status code, the broken one as "Fail" with the body
//      snippet the server returned as its error message.
//   4. The "Per-URL delivery status" grid
//      (`card-purger-alert-webhook-deliveries`) — driven by
//      `listWebhookDeliverySummaries` after the settings refetch the
//      send-test mutation triggers — shows the same two URLs with
//      OK / Failing badges, the failed URL's status code (`HTTP 500`)
//      and a truncated rendering of the error message.
//
// Spinning up two real Node http servers (rather than mocking fetch)
// guarantees we exercise the real per-URL POST/fetch path on the API
// server, which is the only way to prove the per-URL surface really
// renders what the server returns — `page.route` cannot intercept
// outbound requests made by the API server process.

const TAG = `pu${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// Pre-computed bcrypt hash for "TestPass123!" — same value used in
// neighbouring webhook admin specs.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

// Distinctive error body string returned by the failing server so we
// can assert on it inside both surfaces (Last test results + Per-URL
// grid) without false positives from unrelated delivery rows the dev
// DB may already have. The API server wraps a non-2xx response into
// `HTTP <status>: <body snippet>` (see `postPurgerAlertWebhook`), so
// the asserted strings below include this prefix.
const FAIL_BODY = `${TAG}: simulated downstream failure`;
const OK_BODY = "ok";

interface RecordingServer {
  server: http.Server;
  url: string;
  requestCount: number;
}

async function startServer(
  respond: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<RecordingServer> {
  const rec: RecordingServer = {
    server: http.createServer((req, res) => {
      rec.requestCount += 1;
      // Drain the request body so the response can complete cleanly
      // even when the API server posts JSON we don't otherwise care
      // about.
      req.on("data", () => undefined);
      req.on("end", () => respond(req, res));
    }),
    url: "",
    requestCount: 0,
  };
  await new Promise<void>((resolve) =>
    rec.server.listen(0, "127.0.0.1", () => resolve()),
  );
  const addr = rec.server.address() as AddressInfo;
  rec.url = `http://127.0.0.1:${addr.port}/hook`;
  return rec;
}

const fixtures: {
  orgId?: number;
  branchId?: number;
  userId?: number;
  savedWebhookUrls?: string[];
  okServer?: RecordingServer;
  failServer?: RecordingServer;
} = {};

async function q<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // Ensure the digest settings row + columns exist — same defensive
  // bootstrap the neighbouring admin specs use, since the API server
  // creates them lazily on first request and the seed below assumes
  // they're already present.
  await q(
    `ALTER TABLE webhook_purger_digest_settings
       ADD COLUMN IF NOT EXISTS alert_webhook_urls TEXT[] NOT NULL DEFAULT '{}'`,
  ).catch(() => undefined);
  await q(
    `INSERT INTO webhook_purger_digest_settings (id) VALUES (1)
     ON CONFLICT (id) DO NOTHING`,
  ).catch(() => undefined);

  // Snapshot the existing webhook URL list so we can restore it in
  // afterAll. The dev DB may have unrelated URLs configured by other
  // specs or local debugging that we should not clobber permanently.
  const cur = await q<{ alert_webhook_urls: string[] | null }>(
    `SELECT alert_webhook_urls FROM webhook_purger_digest_settings WHERE id = 1`,
  );
  fixtures.savedWebhookUrls = cur[0]?.alert_webhook_urls ?? [];

  // Spin up the two local HTTP servers. The API server runs in the
  // same container as this Playwright worker, so 127.0.0.1 URLs are
  // reachable end-to-end.
  fixtures.okServer = await startServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end(OK_BODY);
  });
  fixtures.failServer = await startServer((_req, res) => {
    res.writeHead(500, { "Content-Type": "text/plain" });
    res.end(FAIL_BODY);
  });

  await q(
    `UPDATE webhook_purger_digest_settings
        SET alert_webhook_urls = $1::text[], updated_at = NOW()
      WHERE id = 1`,
    [[fixtures.okServer.url, fixtures.failServer.url]],
  );

  const [{ id: orgId }] = await q<{ id: number }>(
    `INSERT INTO auth_organizations (name, short_code, is_active)
     VALUES ($1, $2, true) RETURNING id`,
    [`${TAG} Org`, `${TAG.slice(0, 12)}o`],
  );
  fixtures.orgId = orgId;

  const [{ id: branchId }] = await q<{ id: number }>(
    `INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
     VALUES ($1, $2, $3, 'branch', true) RETURNING id`,
    [orgId, `${TAG}-br`, `${TAG} branch`],
  );
  fixtures.branchId = branchId;

  const [{ id: userId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, USERNAME, PASSWORD_HASH, `${TAG} Admin`, branchId],
  );
  fixtures.userId = userId;
});

test.afterAll(async () => {
  try {
    if (fixtures.savedWebhookUrls !== undefined) {
      await q(
        `UPDATE webhook_purger_digest_settings
            SET alert_webhook_urls = $1::text[], updated_at = NOW()
          WHERE id = 1`,
        [fixtures.savedWebhookUrls],
      ).catch(() => undefined);
    }
    // Targeted delete of the delivery-log rows OUR seeded URLs
    // produced — leave any unrelated rows the dev DB already had
    // alone. Both URLs are random localhost ports unique to this run,
    // so an exact `url IN (...)` match is safe.
    const urlsToClean: string[] = [];
    if (fixtures.okServer) urlsToClean.push(fixtures.okServer.url);
    if (fixtures.failServer) urlsToClean.push(fixtures.failServer.url);
    if (urlsToClean.length > 0) {
      await q(
        `DELETE FROM webhook_purger_alert_delivery WHERE url = ANY($1::text[])`,
        [urlsToClean],
      ).catch(() => undefined);
    }
    if (fixtures.userId) {
      await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [
        fixtures.userId,
      ]).catch(() => undefined);
      await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [
        fixtures.userId,
      ]).catch(() => undefined);
      await q(`DELETE FROM auth_users WHERE id = $1`, [fixtures.userId]).catch(
        () => undefined,
      );
    }
    if (fixtures.branchId) {
      await q(`DELETE FROM auth_branches WHERE id = $1`, [
        fixtures.branchId,
      ]).catch(() => undefined);
    }
    if (fixtures.orgId) {
      await q(`DELETE FROM auth_organizations WHERE id = $1`, [
        fixtures.orgId,
      ]).catch(() => undefined);
    }
    for (const rec of [fixtures.okServer, fixtures.failServer]) {
      if (rec) {
        await new Promise<void>((resolve) =>
          rec.server.close(() => resolve()),
        );
      }
    }
  } finally {
    // pool.end() intentionally omitted — see the neighbouring specs.
  }
});

test("admin Send-test alert renders per-URL pass/fail with status code and error message in both the Last-test list and the Per-URL grid", async ({
  page,
}) => {
  await login(page, { username: USERNAME, password: PASSWORD });

  // Wait for the initial settings GET so the page has the seeded
  // webhook URLs in state before we click the test button. The
  // "Per-URL delivery status" grid only renders when
  // `merged.webhookUrls.length > 0`.
  const initialSettings = page.waitForResponse(
    (r) =>
      r.url().includes("/admin/webhook-purger-alert-settings") &&
      !r.url().includes("/send-test") &&
      !r.url().includes("/rotate-secret") &&
      !r.url().includes("/stall-count") &&
      r.request().method() === "GET",
    { timeout: 20_000 },
  );
  await page.goto("/admin");
  await page.getByRole("button", { name: /Purger Digest/i }).click();
  await initialSettings;

  const okUrl = fixtures.okServer!.url;
  const failUrl = fixtures.failServer!.url;

  // Sanity: the textarea reflects our seeded URLs so we know we're
  // looking at the row the API server is reading from.
  const textarea = page.getByTestId("textarea-purger-alert-webhook-urls");
  await expect(textarea).toBeVisible({ timeout: 10_000 });
  await expect(textarea).toHaveValue(new RegExp(escapeRegex(okUrl)));
  await expect(textarea).toHaveValue(new RegExp(escapeRegex(failUrl)));

  // ── Click "Send test alert" and wait for the POST to complete ─────
  const sendTestResp = page.waitForResponse(
    (r) =>
      r.url().includes("/admin/webhook-purger-alert-settings/send-test") &&
      r.request().method() === "POST",
    { timeout: 30_000 },
  );
  // The settings GET fires again on success (invalidateQueries) — the
  // Per-URL grid only refreshes after this second GET resolves with
  // the freshly-recorded delivery summaries.
  const refreshedSettings = page.waitForResponse(
    (r) =>
      r.url().includes("/admin/webhook-purger-alert-settings") &&
      !r.url().includes("/send-test") &&
      !r.url().includes("/rotate-secret") &&
      !r.url().includes("/stall-count") &&
      r.request().method() === "GET",
    { timeout: 30_000 },
  );

  await page.getByTestId("button-send-purger-alert-test").click();

  const testResp = await sendTestResp;
  expect(testResp.status()).toBe(200);
  const testJson = (await testResp.json()) as {
    status: string;
    webhookResults?: Array<{
      url: string;
      ok: boolean;
      statusCode: number | null;
      error: string | null;
    }>;
  };
  // Sanity on the API contract that drives both surfaces.
  expect(testJson.status).toBe("sent");
  expect(testJson.webhookResults?.length).toBe(2);

  await refreshedSettings;

  // Both servers actually received a POST — this is the real proof the
  // per-URL fan-out fired, independent of what the UI rendered.
  expect(fixtures.okServer!.requestCount).toBeGreaterThan(0);
  expect(fixtures.failServer!.requestCount).toBeGreaterThan(0);

  // ── 1. "Last test results" list shows both URLs ────────────────────
  const lastResults = page.getByTestId("card-purger-alert-test-results");
  await expect(lastResults).toBeVisible({ timeout: 15_000 });

  const okRow = page.getByTestId(`row-purger-alert-test-result-${okUrl}`);
  await expect(okRow).toBeVisible();
  await expect(okRow).toContainText(/Pass/i);
  await expect(okRow).toContainText(okUrl);
  // The healthy server returned 200, so the row exposes "HTTP 200".
  await expect(okRow).toContainText(/HTTP\s*200/);

  const failRow = page.getByTestId(`row-purger-alert-test-result-${failUrl}`);
  await expect(failRow).toBeVisible();
  await expect(failRow).toContainText(/Fail/i);
  await expect(failRow).toContainText(failUrl);
  // postPurgerAlertWebhook formats the error as "HTTP <status>: <body>".
  await expect(failRow).toContainText(/HTTP\s*500/);
  await expect(failRow).toContainText(FAIL_BODY);

  // ── 2. "Per-URL delivery status" grid shows both URLs ──────────────
  const grid = page.getByTestId("card-purger-alert-webhook-deliveries");
  await expect(grid).toBeVisible({ timeout: 15_000 });

  const okGridRow = page.getByTestId(
    `row-purger-alert-webhook-delivery-${okUrl}`,
  );
  await expect(okGridRow).toBeVisible();
  await expect(okGridRow).toContainText("OK");
  await expect(okGridRow).toContainText(/HTTP\s*200/);
  // The healthy row's "Last error" column stays empty since we only
  // ever returned 2xx from this server.
  await expect(okGridRow).toContainText(/None/i);

  const failGridRow = page.getByTestId(
    `row-purger-alert-webhook-delivery-${failUrl}`,
  );
  await expect(failGridRow).toBeVisible();
  await expect(failGridRow).toContainText(/Failing/i);
  // The failed row's status code surfaces as "HTTP 500" alongside the
  // captured error body (the actual visible text on the page truncates
  // at 140 chars, but our body is well under that).
  await expect(failGridRow).toContainText(/HTTP\s*500/);
  await expect(failGridRow).toContainText(FAIL_BODY);
});

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
