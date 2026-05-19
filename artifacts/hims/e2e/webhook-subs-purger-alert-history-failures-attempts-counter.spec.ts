import { test, expect } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

// Task #1379 — Browser-level coverage for the "X failures / Y attempts"
// counter in the "Recent delivery history" dialog (PurgerAlertTab on
// /admin → Purger Digest).
//
// Task #1366 pinned the API-level contract (windowAttempts /
// windowFailures stay stable across &success=false), and an existing
// component test covers the rendering in isolation, but nothing
// exercises the real wiring end-to-end: a CSS regression that hides
// the counter, a refactor that swaps the two numbers, or wiring the
// toggle to the totals would all slip through the existing suites.
//
// What this spec proves:
//   1. Seed a deterministic delivery mix for a unique URL —
//      4 failures + 16 successes (= 20 attempts) — directly into
//      `webhook_purger_alert_delivery`, with that URL added to the
//      singleton purger digest settings so the Per-URL grid lists it.
//   2. Open the history dialog from the Per-URL grid.
//   3. Assert the counter span shows the literal text
//      "4 failures / 20 attempts" (both plural).
//   4. Flip the "Failures only" toggle, wait for the refetch with
//      &success=false, and assert:
//        - the counter text is UNCHANGED ("4 failures / 20 attempts"),
//          i.e. it tracks the trailing window totals, not the rendered
//          rows;
//        - the row list shrinks from 20 to 4.

const TAG = `fa${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// Pre-computed bcrypt hash for "TestPass123!" — same value reused by
// the neighbouring webhook admin specs.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

// Distinctive per-run URL so the seeded rows don't collide with any
// other URLs already present in the dev DB.
const URL_A = `https://example.com/__pad1379__/${TAG}`;

const FAILURES = 4;
const SUCCESSES = 16;

const fixtures: {
  orgId?: number;
  branchId?: number;
  userId?: number;
  savedWebhookUrls?: string[];
} = {};

async function q<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

async function seedDelivery(opts: {
  url: string;
  kind: "stall" | "consecutive_failures" | "recovery" | "test";
  success: boolean;
  statusCode: number | null;
  error: string | null;
  minAgo: number;
}) {
  await q(
    `INSERT INTO webhook_purger_alert_delivery
       (url, purger, kind, success, status_code, error, sent_at)
     VALUES
       ($1, 'delivery_body', $2, $3, $4, $5,
        NOW() - ($6 || ' minutes')::interval)`,
    [
      opts.url,
      opts.kind,
      opts.success,
      opts.statusCode,
      opts.error,
      opts.minAgo,
    ],
  );
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // Defensive bootstrap of the singleton settings row + array column.
  // Identical to neighbouring webhook admin specs because the API
  // server only materialises these lazily.
  await q(
    `ALTER TABLE webhook_purger_digest_settings
       ADD COLUMN IF NOT EXISTS alert_webhook_urls TEXT[] NOT NULL DEFAULT '{}'`,
  ).catch(() => undefined);
  await q(
    `INSERT INTO webhook_purger_digest_settings (id) VALUES (1)
     ON CONFLICT (id) DO NOTHING`,
  ).catch(() => undefined);

  // Snapshot the existing webhook URL list so we can restore it after
  // the run — the dev DB may have unrelated URLs configured.
  const cur = await q<{ alert_webhook_urls: string[] | null }>(
    `SELECT alert_webhook_urls FROM webhook_purger_digest_settings WHERE id = 1`,
  );
  fixtures.savedWebhookUrls = cur[0]?.alert_webhook_urls ?? [];

  // Make sure our URL is in the saved list so PurgerAlertTab actually
  // renders the Per-URL grid row (and therefore the "view history"
  // button we click below). We append to the existing list to avoid
  // disturbing other URLs the dev DB had configured.
  const merged = Array.from(
    new Set([...(fixtures.savedWebhookUrls ?? []), URL_A]),
  );
  await q(
    `UPDATE webhook_purger_digest_settings
        SET alert_webhook_urls = $1::text[], updated_at = NOW()
      WHERE id = 1`,
    [merged],
  );

  // Seed a deterministic 4-failures / 16-successes mix for URL_A.
  // Failures live in the older half of the trailing window, successes
  // in the newer half — both blocks fit inside the default limit=20
  // window the dialog opens with.
  for (let i = 0; i < FAILURES; i++) {
    await seedDelivery({
      url: URL_A,
      kind: "stall",
      success: false,
      statusCode: 500,
      error: `HTTP 500: fail-${i}`,
      minAgo: 200 + i,
    });
  }
  for (let i = 0; i < SUCCESSES; i++) {
    await seedDelivery({
      url: URL_A,
      kind: "recovery",
      success: true,
      statusCode: 200,
      error: null,
      minAgo: 100 - i,
    });
  }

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
    // Targeted clean-up of the rows our run seeded — URL_A is unique
    // per run so an exact `url =` match is safe.
    await q(
      `DELETE FROM webhook_purger_alert_delivery WHERE url = $1`,
      [URL_A],
    ).catch(() => undefined);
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
  } finally {
    // pool.end() intentionally omitted — see the neighbouring specs.
  }
});

test("history dialog header shows '4 failures / 20 attempts' and the counter stays stable when 'Failures only' is flipped", async ({
  page,
}) => {
  await login(page, { username: USERNAME, password: PASSWORD });

  // Wait for the initial settings GET so PurgerAlertTab has the
  // seeded webhook URLs in state — the Per-URL grid (and its history
  // button) only render when `merged.webhookUrls.length > 0`.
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

  // Open the history dialog for URL_A. The button lives in the
  // Per-URL grid row keyed by URL.
  const historyButton = page.getByTestId(
    `button-purger-alert-webhook-history-${URL_A}`,
  );
  await expect(historyButton).toBeVisible({ timeout: 15_000 });

  // First load of the dialog = unfiltered (no &success= filter). Wait
  // for that specific request to settle before asserting on the
  // counter, otherwise we'd race against the query's initial fetch.
  const firstFetch = page.waitForResponse(
    (r) =>
      r
        .url()
        .includes(
          `/admin/webhook-purger-alert-deliveries?url=${encodeURIComponent(URL_A)}`,
        ) &&
      !r.url().includes("success=") &&
      r.request().method() === "GET",
    { timeout: 20_000 },
  );
  await historyButton.click();
  const firstResp = await firstFetch;
  expect(firstResp.status()).toBe(200);

  const dialog = page.getByTestId("dialog-purger-alert-webhook-history");
  await expect(dialog).toBeVisible();
  await expect(
    page.getByTestId("text-purger-alert-webhook-history-url"),
  ).toHaveText(URL_A);

  // ── 1. Counter wording in the unfiltered ("all attempts") view ────
  const counter = page.getByTestId("text-purger-alert-webhook-history-counter");
  await expect(counter).toBeVisible();
  // Pin the literal text — wording, pluralisation, and the order of
  // failures-then-attempts must all match. A regression that reads the
  // wrong field or swaps the two numbers would flip this string to
  // e.g. "20 failures / 4 attempts" or "16 failures / 20 attempts".
  await expect(counter).toHaveText("4 failures / 20 attempts");

  // The row list reflects the full 20-attempt window.
  const rows = page.locator(
    '[data-testid^="row-purger-alert-webhook-history-"]',
  );
  await expect(rows).toHaveCount(FAILURES + SUCCESSES);

  // ── 2. Flip "Failures only" and wait for the success=false refetch ─
  const failuresOnlyFetch = page.waitForResponse(
    (r) =>
      r
        .url()
        .includes(
          `/admin/webhook-purger-alert-deliveries?url=${encodeURIComponent(URL_A)}`,
        ) &&
      r.url().includes("success=false") &&
      r.request().method() === "GET",
    { timeout: 20_000 },
  );
  await page
    .getByTestId("switch-purger-alert-webhook-history-failures-only")
    .click();
  const failuresOnlyResp = await failuresOnlyFetch;
  expect(failuresOnlyResp.status()).toBe(200);

  // Row list shrinks to just the 4 failures. Wait for the shrink so
  // we know the new query's render has landed before re-asserting on
  // the counter.
  await expect(rows).toHaveCount(FAILURES);

  // Counter wording is UNCHANGED — this is the whole point of the
  // server-computed `windowAttempts`/`windowFailures` contract. A
  // refactor that wired the toggle into the totals would flip this to
  // e.g. "4 failures / 4 attempts".
  await expect(counter).toHaveText("4 failures / 20 attempts");
});
